use super::protocol::*;
use reqwest::{redirect::Policy, Client, Response, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::Duration,
};
pub const OFFLINE: &str = "offline";

async fn checked(response: reqwest::Result<Response>) -> Result<Response> {
    let r = response.map_err(|_| OFFLINE)?;
    match r.status() {
        StatusCode::OK => Ok(r),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err("denied"),
        StatusCode::TOO_MANY_REQUESTS => Err("limited"),
        status if status.is_server_error() => Err(OFFLINE),
        _ => Err(INVALID),
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    ticket: String,
    expires: u64,
    sha256: String,
}
pub struct Store<'a> {
    pub config: &'a Config,
    client: Client,
}
impl<'a> Store<'a> {
    pub fn new(config: &'a Config) -> Result<Self> {
        let client = Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(18))
            .build()
            .map_err(|_| OFFLINE)?;
        Ok(Self { config, client })
    }
    async fn post<T: serde::de::DeserializeOwned>(
        &self,
        op: &str,
        secret: &str,
        body: Value,
    ) -> Result<T> {
        let mut r = checked(
            self.client
                .post(format!("{}/v1/{op}", self.config.origin))
                .bearer_auth(secret)
                .header("Content-Type", "application/json")
                .body(body.to_string())
                .send()
                .await,
        )
        .await?;
        let mut buf = Vec::new();
        while let Some(chunk) = r.chunk().await.map_err(|_| OFFLINE)? {
            if buf.len() + chunk.len() > 32768 {
                return Err(INVALID);
            }
            buf.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&buf).map_err(|_| INVALID)
    }
    pub async fn activate(&self, code: &str) -> Result<Session> {
        if !token(code) {
            return Err(INVALID);
        }
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| "credentials")?;
        let id = digest(&bytes);
        let next: Session = self
            .post(
                "activate",
                code,
                json!({"installation":id,"product":PRODUCT}),
            )
            .await?;
        if next.installation != id {
            return Err(INVALID);
        }
        next.validate(self.config, now())?;
        Ok(next)
    }
    pub async fn refresh(&self, session: &Session) -> Result<Session> {
        let next: Session = self
            .post(
                "refresh",
                &session.token,
                json!({"installation":session.installation}),
            )
            .await?;
        if next.installation != session.installation {
            return Err(INVALID);
        }
        next.validate(self.config, now())?;
        Ok(next)
    }
    pub async fn deactivate(&self, s: &Session) -> Result<()> {
        let reply: Value = self
            .post(
                "deactivate",
                &s.token,
                json!({"installation":s.installation}),
            )
            .await?;
        if reply != json!({"deactivated":true}) {
            return Err(INVALID);
        }
        Ok(())
    }
    pub async fn check(&self, s: &Session, target: &str) -> Result<Option<Offer>> {
        s.validate(self.config, now())?;
        let signed: Option<Signed> = self
            .post("check", &s.token, json!({"target":target,"current":BUILD}))
            .await?;
        let Some(signed) = signed else {
            return Ok(None);
        };
        let offer: Offer = signed.read(&self.config.license)?;
        offer.validate(target, now())?;
        Ok(Some(offer))
    }
    pub async fn download(
        &self,
        s: &Session,
        offer: &Offer,
        target: &str,
        progress: &AtomicU64,
        stop: &AtomicBool,
    ) -> Result<Vec<u8>> {
        s.validate(self.config, now())?;
        offer.validate(target, now())?;
        let artifact = json!({
            "kind": "update",
            "target": target,
            "version": offer.version,
            "sha256": offer.sha256
        });
        let grant: Grant = self.post("authorize", &s.token, artifact).await?;
        if !token(&grant.ticket)
            || grant.expires <= now()
            || grant.expires > now() + 300
            || grant.sha256 != offer.sha256
        {
            return Err("denied");
        }
        let mut r = checked(
            self.client
                .get(format!("{}/v1/download", self.config.origin))
                .bearer_auth(&grant.ticket)
                .timeout(Duration::from_secs(300))
                .send()
                .await,
        )
        .await?;
        if r.content_length() != Some(offer.size) {
            return Err("corrupt");
        }
        let mut buf = Vec::new();
        buf.try_reserve_exact(offer.size as usize)
            .map_err(|_| "space")?;
        while let Some(chunk) = r.chunk().await.map_err(|_| "interrupted")? {
            if stop.load(Ordering::Acquire) {
                return Err("cancelled");
            }
            if buf.len() + chunk.len() > offer.size as usize {
                return Err("corrupt");
            }
            buf.extend_from_slice(&chunk);
            progress.store(buf.len() as u64, Ordering::Release);
        }
        if buf.len() as u64 != offer.size {
            return Err("interrupted");
        }
        offer.verify(self.config, &buf)?;
        Ok(buf)
    }
}
