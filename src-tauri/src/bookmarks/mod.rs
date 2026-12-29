//! No browser session, proxies, ambient authentication, automatic redirects
//! or compression. All origins, including secondary resources, use this path.
pub mod cache;
pub mod html;
use crate::{
    domain::ensure,
    error::{Error, Result},
};
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header,
};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tokio::sync::{oneshot, OnceCell, Semaphore};
use url::{Host, Url};

pub fn parse(raw: &str) -> Result<Url> {
    ensure(
        raw.len() <= 4096
            && raw.split_once("://").is_some_and(|(scheme, _)| {
                scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
            })
            && !raw.contains(['\\', '\0'])
            && !raw.contains(char::is_whitespace)
            && !raw.contains(char::is_control)
            && raw.split_once("://").is_some_and(|(_, tail)| {
                !tail.starts_with('/')
                    && !tail
                        .split(['/', '?', '#'])
                        .next()
                        .unwrap_or_default()
                        .contains('@')
            }),
    )?;
    let url = Url::parse(raw).map_err(|_| Error::Invalid)?;
    ensure(
        matches!(url.scheme(), "http" | "https")
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.as_str().len() <= 4096,
    )?;
    Ok(url)
}
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => !matches!(
            v.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, ..]
                | [192, 31, 196, _]
                | [192, 52, 193, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [192, 175, 48, _]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
                | [168, 63, 129, 16]
        ),
        IpAddr::V6(v) => {
            let [a, b, c, ..] = v.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b, c),
                    (0x2001, 0..=0x1ff | 0xdb8, _)
                        | (0x2002 | 0x3ffe, _, _)
                        | (0x3fff, 0..=0xfff, _)
                        | (0x2620, 0x4f, 0x8000)
                )
        }
    }
}
type Net<T> = std::result::Result<T, &'static str>;
fn destination(url: &Url) -> Net<()> {
    let ok = match url.host() {
        Some(Host::Domain(s)) => {
            s.contains('.')
                && !s.ends_with('.')
                && !s.contains("..")
                && !matches!(
                    s.rsplit('.').next(),
                    Some(
                        "localhost"
                            | "local"
                            | "home"
                            | "internal"
                            | "arpa"
                            | "test"
                            | "invalid"
                            | "onion"
                            | "alt"
                            | "lan"
                    )
                )
                && s.len() <= 253
                && s.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && label
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
        }
        Some(Host::Ipv4(v)) => public(v.into()),
        Some(Host::Ipv6(v)) => public(v.into()),
        None => false,
    };
    if !ok || url.port().is_some() {
        Err("restricted")
    } else {
        Ok(())
    }
}
struct Pinned(String, Vec<SocketAddr>);
impl Resolve for Pinned {
    fn resolve(&self, name: Name) -> Resolving {
        let addresses = self.1.clone();
        let matches = name.as_str() == self.0;
        Box::pin(async move {
            if !matches {
                return Err("unexpected destination".into());
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}
fn redirect(u: &Url, location: &str) -> Net<Url> {
    let next = u
        .join(location)
        .ok()
        .and_then(|x| parse(x.as_str()).ok())
        .ok_or("restricted")?;
    if u.scheme() == "https" && next.scheme() != "https" {
        return Err("restricted");
    }
    destination(&next)?;
    Ok(next)
}
fn validate_addresses(ips: &[SocketAddr]) -> Net<()> {
    if ips.is_empty() {
        return Err("offline");
    }
    if ips.len() > 64 || ips.iter().any(|a| !public(a.ip())) {
        return Err("restricted");
    }
    Ok(())
}
fn check_size(length: usize, max: usize) -> Net<()> {
    if length > max {
        Err("too large")
    } else {
        Ok(())
    }
}
async fn read_response(mut r: reqwest::Response, image: bool) -> Net<Vec<u8>> {
    let max = if image { 2097152 } else { 524288 };
    match r.status().as_u16() {
        200 => (),
        401 | 403 | 429 => return Err("restricted"),
        _ => return Err("unavailable"),
    }
    let mime = r
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if r.headers().contains_key(header::CONTENT_ENCODING)
        || (if image {
            !mime.starts_with("image/")
        } else {
            !matches!(mime.as_str(), "text/html" | "application/xhtml+xml")
        })
    {
        return Err("unsupported");
    }
    if r.content_length().is_some_and(|v| v > max as u64) {
        return Err("too large");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| "failed")? {
        check_size(bytes.len() + chunk.len(), max)?;
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
#[derive(Clone)]
pub struct Report {
    pub status: &'static str,
    pub metadata: Option<html::Metadata>,
    pub image: Option<String>,
    pub icon: Option<String>,
}
impl Report {
    pub fn failure(status: &'static str) -> Self {
        Self {
            status,
            metadata: None,
            image: None,
            icon: None,
        }
    }
}

type Flight = OnceCell<Report>;
#[derive(Default)]
struct Active {
    epoch: u64,
    subscribers: HashMap<String, (bool, oneshot::Sender<()>)>,
    requests: HashMap<(String, String), Weak<Flight>>,
    hosts: HashMap<String, Weak<Semaphore>>,
}
pub struct Fetcher {
    active: Mutex<Active>,
    cpu: Arc<Semaphore>,
}
impl Default for Fetcher {
    fn default() -> Self {
        Self {
            active: Mutex::default(),
            cpu: Arc::new(Semaphore::new(2)),
        }
    }
}
fn shared<T>(weak: &mut Weak<T>, new: impl FnOnce() -> T) -> Arc<T> {
    weak.upgrade().unwrap_or_else(|| {
        let a = Arc::new(new());
        *weak = Arc::downgrade(&a);
        a
    })
}
impl Fetcher {
    fn host(&self, name: &str) -> Net<Arc<Semaphore>> {
        let mut active = self.active.lock().map_err(|_| "failed")?;
        active.hosts.retain(|_, v| v.strong_count() > 0);
        Ok(shared(active.hosts.entry(name.into()).or_default(), || {
            Semaphore::new(1)
        }))
    }
    async fn get(&self, mut u: Url, image: bool) -> Net<(Url, Vec<u8>)> {
        for _ in 0..=4 {
            destination(&u)?;
            let host = u.host_str().ok_or("restricted")?.to_owned();
            let _slot = self
                .host(&host)?
                .acquire_owned()
                .await
                .map_err(|_| "failed")?;
            let ips = match u.host() {
                Some(Host::Domain(d)) => tokio::net::lookup_host((format!("{d}."), 0))
                    .await
                    .map_err(|_| "offline")?
                    .take(65)
                    .collect::<Vec<_>>(),
                _ => u.socket_addrs(|| None).map_err(|_| "restricted")?,
            };
            validate_addresses(&ips)?;
            let client = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .referer(false)
                .no_gzip()
                .no_brotli()
                .no_deflate()
                .no_zstd()
                .http1_only()
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(8))
                .dns_resolver(Arc::new(Pinned(host, ips)))
                .build()
                .map_err(|_| "failed")?;
            u.set_fragment(None);
            let r = client
                .get(u.clone())
                .header(header::ACCEPT_ENCODING, "identity")
                .header(header::USER_AGENT, "VisualKnowledgeManager/1.0")
                .send()
                .await
                .map_err(|e| {
                    if e.is_timeout() || e.is_connect() {
                        "offline"
                    } else {
                        "failed"
                    }
                })?;
            if r.status().is_redirection() {
                let target = r
                    .headers()
                    .get(header::LOCATION)
                    .and_then(|x| x.to_str().ok())
                    .ok_or("failed")?;
                u = redirect(&u, target)?;
                continue;
            }
            let bytes = read_response(r, image).await?;
            return Ok((u, bytes));
        }
        Err("redirect limit")
    }
    async fn blocking<T: Send + 'static>(&self, f: impl FnOnce() -> T + Send + 'static) -> Net<T> {
        let permit = self
            .cpu
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "failed")?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            f()
        })
        .await
        .map_err(|_| "failed")
    }
    async fn fetch(&self, root: PathBuf, w: String, url: Url) -> Net<Report> {
        let (base, body) = self.get(url, false).await?;
        let secure = base.scheme() == "https";
        let meta = self.blocking(move || html::extract(&base, &body)).await?;
        let mut report = Report::failure("cached");
        for (icon, src) in [(false, &meta.image), (true, &meta.icon)] {
            let Some(resource) = src.as_ref().and_then(|s| parse(s).ok()) else {
                continue;
            };
            if secure && resource.scheme() != "https" {
                continue;
            }
            let Ok(Ok((_, bytes))) =
                tokio::time::timeout(Duration::from_secs(4), self.get(resource, true)).await
            else {
                continue;
            };
            let (dir, workspace) = (root.clone(), w.clone());
            let hash = self
                .blocking(move || cache::save(&dir, &workspace, bytes, icon))
                .await?
                .ok();
            if icon {
                report.icon = hash
            } else {
                report.image = hash
            }
        }
        report.metadata = Some(meta);
        Ok(report)
    }
    // Capture before asynchronous authorization. Revocation also invalidates
    // requests that have not yet reached the subscriber map.
    pub fn consent_epoch(&self) -> Result<u64> {
        Ok(self.active.lock().map_err(|_| Error::Worker)?.epoch)
    }
    pub fn revoke_automatic(&self) -> Result<()> {
        let mut a = self.active.lock().map_err(|_| Error::Worker)?;
        a.epoch = a.epoch.wrapping_add(1);
        a.subscribers.retain(|_, (automatic, _)| !*automatic);
        Ok(())
    }
    pub fn cancel(&self, id: &str) {
        if let Ok(mut a) = self.active.lock() {
            if let Some((_, sender)) = a.subscribers.remove(id) {
                let _ = sender.send(());
            }
        }
    }
    pub async fn run(
        &self,
        id: String,
        workspace: String,
        url: String,
        root: PathBuf,
        consent: Option<u64>,
    ) -> Result<Report> {
        let parsed = parse(&url)?;
        self.coalesce(id, workspace.clone(), url, consent, async move {
            match tokio::time::timeout(Duration::from_secs(20), self.fetch(root, workspace, parsed))
                .await
            {
                Ok(Ok(report)) => report,
                Ok(Err(s)) => Report::failure(s),
                Err(_) => Report::failure("offline"),
            }
        })
        .await
    }
    async fn coalesce(
        &self,
        id: String,
        w: String,
        url: String,
        consent: Option<u64>,
        task: impl std::future::Future<Output = Report>,
    ) -> Result<Report> {
        let (tx, mut rx) = oneshot::channel();
        let flight = {
            let mut a = self.active.lock().map_err(|_| Error::Worker)?;
            if consent.is_some_and(|epoch| epoch != a.epoch) {
                return Err(Error::Cancelled);
            }
            a.requests.retain(|_, v| v.strong_count() > 0);
            a.subscribers.retain(|_, (_, sender)| !sender.is_closed());
            if a.subscribers.len() >= 12
                || a.subscribers.contains_key(&id)
                || (a.requests.len() >= 3 && !a.requests.contains_key(&(w.clone(), url.clone())))
            {
                return Err(Error::Busy);
            }
            a.subscribers.insert(id.clone(), (consent.is_some(), tx));
            shared(a.requests.entry((w, url)).or_default(), OnceCell::new)
        };
        let result = tokio::select! {
            biased;
            _=&mut rx=>return Err(Error::Cancelled),
            r=flight.get_or_init(||task)=>r.clone(),
        };
        // Cancellation may win while the final response is being cloned.
        // Never remove a replacement subscription using the same item ID.
        let mut active = self.active.lock().map_err(|_| Error::Worker)?;
        if !matches!(rx.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
            return Err(Error::Cancelled);
        }
        active.subscribers.remove(&id);
        Ok(result)
    }
}
#[cfg(test)]
mod tests;
