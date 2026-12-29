use super::*;

#[test]
fn normalized_http_only() {
    assert_eq!(
        parse("HTTPS://Example.COM:443/a/../b?x=1&x=2#s")
            .unwrap()
            .as_str(),
        "https://example.com/b?x=1&x=2#s"
    );
    for url in [
        "https:/x",
        "data:,x",
        "https://a:b@example.org",
        "file:///etc",
        "javascript:alert(1)",
        "https://@example.com",
        "https://example.com\n",
        "https://ex ample.com",
    ] {
        assert!(parse(url).is_err());
    }
}
#[test]
fn every_hop_requires_only_public_addresses() {
    let base = parse("https://example.org").unwrap();
    for host in [
        "localhost",
        "localhost.local",
        "10.0.0.1",
        "169.254.169.254",
        "127.1",
        "0x7f000001",
        "100.64.0.1",
        "172.31.0.1",
        "192.0.2.1",
        "192.168.1.1",
        "[::ffff:192.168.1.1]",
        "[::1]",
        "[fe80::1]",
        "[fc00::1]",
        "[2002:7f00:1::]",
        "[2001:db8::1]",
        "[64:ff9b::1]",
        "224.0.0.1",
        "example.org:6543",
        "bad.internal",
        "name.alt",
        "[3ffe::1]",
    ] {
        assert!(redirect(&base, &format!("//{host}/")).is_err(), "{host}");
    }
    assert!(redirect(&base, "http://example.org").is_err());
    assert_eq!(redirect(&base, "/good").unwrap().path(), "/good");
    let good = "93.184.216.34:443".parse().unwrap();
    validate_addresses(&[good]).unwrap();
    assert!(validate_addresses(&[good, "127.0.0.1:443".parse().unwrap()]).is_err());
    assert!(check_size(524289, 524288).is_err());
}
#[test]
fn inert_head_only_and_fallbacks() {
    let base = parse("https://example.org/a/page").unwrap();
    let h=html::extract(&base,br#"<title>Ignore</title><script>"<meta property="og:title" content="script">"</script>
    <meta name="twitter:title" content="Second"><meta property="og:title" content="First &amp; best">
    <meta name="description" content="Description"><link rel="canonical" href="../home">
    <link rel="shortcut icon" href="/logo.png"><meta name="twitter:image" content="photo.jpg">
    <body><meta name="og:site_name" content="wrong">"#);
    assert_eq!(h.title, "First & best");
    assert_eq!(h.site, "");
    assert_eq!(h.description, "Description");
    assert_eq!(h.canonical.unwrap(), "https://example.org/home");
    assert_eq!(h.icon.unwrap(), "https://example.org/logo.png");
    assert_eq!(h.image.unwrap(), "https://example.org/a/photo.jpg");
    let h = html::extract(
        &base,
        b"<title>Basic &amp; safe</title><meta property='og:image' content='javascript:alert(1)'><",
    );
    assert_eq!(h.title, "Basic & safe");
    assert!(h.image.is_none());
}
fn png(n: u32) -> Vec<u8> {
    let mut out = std::io::Cursor::new(Vec::new());
    image::RgbaImage::new(n, n)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}
#[test]
fn bounded_cache_reuse_eviction_and_isolation() {
    let d = tempfile::tempdir().unwrap();
    let w = "b".repeat(32);
    let save = |bytes| cache::save(d.path(), &w, bytes, false);
    for bad in [png(1), b"<svg onload='bad'/>".to_vec(), vec![0; 2097153]] {
        assert!(save(bad).is_err())
    }
    let key = save(png(100)).unwrap();
    assert_eq!(save(png(100)).unwrap(), key);
    let load = || cache::load(d.path(), &w, &key, false);
    assert_eq!(load().unwrap().len(), 224 * 128 * 4);
    assert!(cache::load(d.path(), &"a".repeat(32), &key, false).is_err());
    let base = d.path().join("site-images");
    assert_eq!(base.read_dir().unwrap().count(), 1);
    std::fs::write(base.join(&key[..2]), vec![5; 224 * 128 * 4]).unwrap();
    assert!(load().is_err());
}
#[tokio::test]
async fn coalesces_and_cancels_without_network() {
    let pool = Fetcher::default();
    let host = pool.host("example.org").unwrap();
    let _permit = host.acquire().await.unwrap();
    assert!(pool.host("example.org").unwrap().try_acquire().is_err());
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let request = |id: &str| {
        pool.coalesce(
            id.to_owned(),
            "w".into(),
            "https://example.org".into(),
            None,
            async {
                calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                tokio::task::yield_now().await;
                Report::failure("offline")
            },
        )
    };
    let (a, b) = tokio::join!(request("1"), request("2"));
    assert!(a.is_ok() && b.is_ok());
    assert_eq!(calls.into_inner(), 1);
    let (result, _) = tokio::join!(
        pool.coalesce(
            "3".into(),
            "w".into(),
            "x".into(),
            None,
            std::future::pending()
        ),
        async {
            tokio::task::yield_now().await;
            pool.cancel("3")
        }
    );
    assert!(matches!(result, Err(Error::Cancelled)));
    assert!(pool.active.lock().unwrap().subscribers.is_empty())
}

#[tokio::test]
#[ignore = "manual concurrent metadata and cache workload"]
async fn refresh_scale() {
    let d = tempfile::tempdir().unwrap();
    let w = "f".repeat(32);
    let bytes = png(512);
    let pool = Fetcher::default();
    let base = parse("https://fixture.example.org").unwrap();
    let head=b"<title>Station</title><meta property='og:title' content='Station register'><meta property='og:image' content='ocean.png'>";
    let run = |i: usize| {
        let url = base.join(&format!("/{i}")).unwrap();
        let dir = d.path().to_owned();
        let owner = w.clone();
        let image = bytes.clone();
        pool.coalesce(i.to_string(), w.clone(), url.to_string(), None, async {
            tokio::time::sleep(Duration::from_millis(5)).await;
            let (meta, key) = pool
                .blocking(move || {
                    let meta = html::extract(&url, head);
                    let key = cache::save(&dir, &owner, image, false).unwrap();
                    (meta, key)
                })
                .await
                .unwrap();
            Report {
                metadata: Some(meta),
                image: Some(key),
                ..Report::failure("cached")
            }
        })
    };
    let t = std::time::Instant::now();
    for _ in 0..40 {
        let (a, b, c) = tokio::join!(run(0), run(1), run(2));
        for r in [a, b, c] {
            assert_eq!(r.unwrap().metadata.unwrap().title, "Station register")
        }
    }
    println!("120 simulated refreshes in {:?}", t.elapsed());
    let key = cache::save(d.path(), &w, bytes, false).unwrap();
    let start = std::time::Instant::now();
    for _ in 0..200 {
        cache::load(d.path(), &w, &key, false).unwrap();
    }
    println!("cache read mean {:?}", start.elapsed() / 200);
    let t = std::time::Instant::now();
    for i in 0..512u32 {
        let mut pic = image::RgbaImage::new(224, 128);
        pic.put_pixel(
            0,
            0,
            image::Rgba([(i % 256) as u8, (i / 256) as u8, 0, 255]),
        );
        let mut data = std::io::Cursor::new(Vec::new());
        pic.write_to(&mut data, image::ImageFormat::Png).unwrap();
        cache::save(d.path(), &w, data.into_inner(), false).unwrap();
    }
    let slots = d.path().join("site-images").read_dir().unwrap().count();
    assert!(slots <= 256);
    println!("512 inserts in {:?}, {slots} slots retained", t.elapsed());
}

#[tokio::test]
async fn controlled_http_responses_reject_inflation_and_oversize() {
    use tauri::http::Response;
    let build = || Response::builder().header("Content-Type", "text/html; charset=utf-8");
    let response = build().body("<title>OK</title>").unwrap();
    assert_eq!(
        read_response(response.into(), false).await.unwrap(),
        b"<title>OK</title>"
    );
    for bad in [
        build()
            .header("Content-Encoding", "gzip")
            .body(Vec::new())
            .unwrap(),
        build().body(vec![0; 524289]).unwrap(),
        build().status(403).body(vec![]).unwrap(),
        Response::builder()
            .header("Content-Type", "application/javascript")
            .body(vec![])
            .unwrap(),
    ] {
        assert!(read_response(bad.into(), false).await.is_err())
    }
}

#[tokio::test]
async fn withdrawing_consent_stops_running_and_queued_automatic_work() {
    let pool = Fetcher::default();
    let epoch = pool.consent_epoch().unwrap();
    let run = || {
        pool.coalesce(
            "1".into(),
            "w".into(),
            "url".into(),
            Some(epoch),
            std::future::pending(),
        )
    };
    let (a, b) = tokio::join!(run(), async {
        tokio::task::yield_now().await;
        pool.revoke_automatic().unwrap();
        run().await
    });
    assert!(matches!(a, Err(Error::Cancelled)) && matches!(b, Err(Error::Cancelled)));
    assert!(pool
        .coalesce("1".into(), "w".into(), "url".into(), None, async {
            Report::failure("offline")
        })
        .await
        .is_ok());
}

#[tokio::test]
async fn cancellation_during_completion_and_dropped_requests() {
    let pool = Fetcher::default();
    let result = pool
        .coalesce("a".into(), "w".into(), "url".into(), None, async {
            pool.cancel("a");
            Report::failure("offline")
        })
        .await;
    assert!(matches!(result, Err(Error::Cancelled)));
    let mut abandoned = Box::pin(pool.coalesce(
        "a".into(),
        "w".into(),
        "url".into(),
        None,
        std::future::pending(),
    ));
    tokio::select! {biased;_= &mut abandoned=>panic!("unexpected completion"),_=tokio::task::yield_now()=>{}}
    drop(abandoned);
    assert!(pool
        .coalesce("a".into(), "w".into(), "url".into(), None, async {
            Report::failure("offline")
        })
        .await
        .is_ok());
}
