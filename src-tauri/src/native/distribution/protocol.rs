//! The store signs exact UTF-8 bytes. Verify before deserializing any claim.
//! No renderer-supplied URL, target, public key, artifact or version comparator.
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use visual_knowledge_manager::storage::{backup, VERSION};

pub const PRODUCT: &str = "com.solodevabu.visualknowledgemanager";
pub const BUILD: &str = env!("CARGO_PKG_VERSION");
pub const LIMIT: u64 = 128 << 20;
pub const INVALID: &str = "invalid";
pub const SIGNATURE: &str = "signature";
pub type Result<T> = std::result::Result<T, &'static str>;
pub fn now() -> u64 {
    backup::now() / 1000
}
pub fn target() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some("windows-x86_64"),
        ("macos", "aarch64") => Some("darwin-aarch64"),
        _ => None,
    }
}
pub fn token(s: &str) -> bool {
    (24..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
pub fn digest(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn decode(s: &str) -> Result<String> {
    let bytes = STANDARD.decode(s).map_err(|_| SIGNATURE)?;
    String::from_utf8(bytes).map_err(|_| SIGNATURE)
}
fn key(s: &str) -> Result<PublicKey> {
    PublicKey::decode(&decode(s)?).map_err(|_| SIGNATURE)
}
fn signature(s: &str) -> Result<Signature> {
    Signature::decode(&decode(s)?).map_err(|_| SIGNATURE)
}
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub origin: String,
    pub license: String,
    pub updater: String,
}
impl Config {
    pub fn validate(&self, mock: bool) -> Result<()> {
        let url = url::Url::parse(&self.origin).map_err(|_| INVALID)?;
        if url.origin().ascii_serialization() != self.origin
            || !url.username().is_empty()
            || url.password().is_some()
            || if mock {
                url.scheme() != "http"
                    || url.host_str() != Some("127.0.0.1")
                    || url.port().is_none()
            } else {
                url.scheme() != "https"
                    || url
                        .domain()
                        .is_none_or(|d| !d.contains('.') || d.ends_with(".local"))
            }
        {
            return Err(INVALID);
        }
        for k in [&self.license, &self.updater] {
            key(k)?;
        }
        if decode(&self.license)?.lines().nth(1) == decode(&self.updater)?.lines().nth(1) {
            return Err(INVALID);
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Signed {
    pub payload: String,
    pub signature: String,
}
impl Signed {
    pub fn read<T: serde::de::DeserializeOwned>(&self, public: &str) -> Result<T> {
        key(public)?
            .verify(self.payload.as_bytes(), &signature(&self.signature)?, false)
            .map_err(|_| SIGNATURE)?;
        serde_json::from_str(&self.payload).map_err(|_| INVALID)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Claims {
    purpose: String,
    product: String,
    installation: String,
    credential: String,
    issued: u64,
    pub expires: u64,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Session {
    pub installation: String,
    pub token: String,
    pub receipt: Signed,
}
impl Session {
    pub fn validate(&self, c: &Config, at: u64) -> Result<Claims> {
        let r: Claims = self.receipt.read(&c.license)?;
        if !token(&self.token)
            || !token(&self.installation)
            || r.purpose != "entitlement-v1"
            || r.product != PRODUCT
            || r.installation != self.installation
            || r.credential != digest(self.token.as_bytes())
            || r.issued > at.saturating_add(300)
            || r.expires <= r.issued
        {
            return Err(INVALID);
        }
        if r.expires <= at {
            return Err("expired");
        }
        Ok(r)
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Offer {
    pub purpose: String,
    pub product: String,
    pub target: String,
    pub version: String,
    pub schema: i64,
    pub notes: String,
    pub size: u64,
    pub sha256: String,
    pub signature: String,
    pub expires: u64,
}
impl Offer {
    pub fn validate(&self, platform: &str, at: u64) -> Result<()> {
        let v = Version::parse(&self.version).map_err(|_| INVALID)?;
        if self.purpose != "release-v1"
            || self.product != PRODUCT
            || self.target != platform
            || self.schema < VERSION
            || !v.pre.is_empty()
            || !v.build.is_empty()
            || v <= Version::parse(BUILD).map_err(|_| INVALID)?
        {
            return Err("incompatible");
        }
        if self.expires <= at || self.expires > at.saturating_add(86400) {
            return Err("stale");
        }
        if self.notes.len() > 8192
            || !(1..=LIMIT).contains(&self.size)
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(INVALID);
        }
        Ok(())
    }
    pub fn verify(&self, c: &Config, bytes: &[u8]) -> Result<()> {
        if bytes.len() as u64 != self.size || digest(bytes) != self.sha256 {
            return Err("corrupt");
        }
        let sig = signature(&self.signature)?;
        key(&c.updater)?
            .verify(bytes, &sig, true)
            .map_err(|_| SIGNATURE)?;
        if sig
            .trusted_comment()
            .split('\t')
            .find_map(|f| f.strip_prefix("version:"))
            != Some(self.version.as_str())
        {
            return Err(SIGNATURE);
        }
        Ok(())
    }
}
