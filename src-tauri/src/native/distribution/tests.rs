use super::{client::Store, protocol::*};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};

struct Fixture(Child);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn fixture(scenario: &str) -> (Fixture, Config, String) {
    let mut proc = Fixture(
        Command::new("node")
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../scripts/store-mock.mjs"
            ))
            .arg(scenario)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut raw = String::new();
    BufReader::new(proc.0.stdout.take().unwrap())
        .read_line(&mut raw)
        .unwrap();
    let reply: Value = serde_json::from_str(&raw).unwrap();
    let config: Config = serde_json::from_value(reply["config"].clone()).unwrap();
    config.validate(true).unwrap();
    assert!(config.validate(false).is_err());
    (proc, config, reply["code"].as_str().unwrap().to_string())
}
#[test]
fn signed_activation_offline_license_and_authenticated_update() {
    tauri::async_runtime::block_on(async {
        let (server, c, code) = fixture("normal");
        let api = Store::new(&c).unwrap();
        assert_eq!(api.activate("bad").await.err(), Some(INVALID));
        assert_eq!(api.activate(&"a".repeat(32)).await.err(), Some("denied"));
        let s = api.activate(&code).await.unwrap();
        let saved = serde_json::to_vec(&s).unwrap();
        assert!(saved.len() < 2400);
        let mut clone = s.clone();
        clone.installation = "b".repeat(64);
        assert_eq!(clone.validate(&c, now()).err(), Some(INVALID));
        clone = s.clone();
        clone.token = "c".repeat(32);
        assert_eq!(clone.validate(&c, now()).err(), Some(INVALID));
        let renewed = api.refresh(&s).await.unwrap();
        let platform = "darwin-aarch64";
        let mut o = api.check(&renewed, platform).await.unwrap().unwrap();
        assert_eq!(o.validate("windows-x86_64", now()), Err("incompatible"));
        assert_eq!(o.validate(platform, o.expires), Err("stale"));
        let n = AtomicU64::new(0);
        let stop = AtomicBool::new(false);
        let bytes = api.download(&s, &o, platform, &n, &stop).await.unwrap();
        assert_eq!(n.load(Ordering::Acquire), o.size);
        let mut wrong = c.clone();
        wrong.updater = c.license.clone();
        assert_eq!(o.verify(&wrong, &bytes), Err(SIGNATURE));
        o.version = BUILD.into();
        assert!(o.validate(platform, now()).is_err());
        o.version = "0.0.1".into();
        assert!(o.validate(platform, now()).is_err());
        o.version = "10.0.0".into();
        assert_eq!(o.verify(&c, &bytes), Err(SIGNATURE));
        o.schema = 13;
        assert!(o.validate(platform, now()).is_err());
        api.deactivate(&s).await.unwrap();
        assert_eq!(api.check(&s, platform).await.err(), Some("denied"));
        drop(server);
        let offline: Session = serde_json::from_slice(&saved).unwrap();
        let claims = offline.validate(&c, now()).unwrap();
        assert_eq!(offline.validate(&c, claims.expires).err(), Some("expired"));
        assert_eq!(api.refresh(&offline).await.err(), Some("offline"));
    });
}
#[test]
fn bad_grants_signatures_and_partial_downloads_fail_closed() {
    tauri::async_runtime::block_on(async {
        for (scenario, error) in [
            ("malformed", INVALID),
            ("expired", "expired"),
            ("invalid", SIGNATURE),
            ("corrupt", "corrupt"),
            ("rollback", SIGNATURE),
            ("wrong-file", "denied"),
            ("stale-ticket", "denied"),
            ("interrupted", "interrupted"),
        ] {
            let (_server, c, code) = fixture(scenario);
            let api = Store::new(&c).unwrap();
            let result = api.activate(&code).await;
            if matches!(scenario, "invalid" | "expired" | "malformed") {
                assert_eq!(result.err(), Some(error));
                continue;
            }
            let s = result.unwrap();
            let t = "windows-x86_64";
            let o = api.check(&s, t).await.unwrap().unwrap();
            assert_eq!(
                api.download(&s, &o, t, &AtomicU64::new(0), &AtomicBool::new(false))
                    .await
                    .err(),
                Some(error),
                "{scenario}"
            );
        }
    });
}
