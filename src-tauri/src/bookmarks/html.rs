use html5ever::tokenizer::{
    states::RawKind, BufferQueue, TagKind, Token, TokenSink, TokenSinkResult, Tokenizer,
};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use url::Url;

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Metadata {
    pub title: String,
    pub description: String,
    pub site: String,
    pub canonical: Option<String>,
    pub image: Option<String>,
    pub icon: Option<String>,
}

#[derive(Default)]
struct Head {
    title: String,
    inside: bool,
    done: bool,
    tags: std::collections::HashMap<String, String>,
}
#[derive(Default)]
struct Sink(RefCell<Head>);
impl TokenSink for Sink {
    type Handle = ();
    fn process_token(&self, t: Token, _: u64) -> TokenSinkResult<()> {
        use TokenSinkResult::*;
        let mut h = self.0.borrow_mut();
        if h.done {
            return Continue;
        }
        match t {
            Token::CharacterTokens(text) if h.inside && h.title.len() < 512 => {
                h.title.extend(text.chars().take(512))
            }
            Token::TagToken(tag) => {
                let name = tag.name.as_ref();
                if tag.kind == TagKind::EndTag {
                    if name == "title" {
                        h.inside = false
                    }
                    if name == "head" {
                        h.done = true
                    }
                    return Continue;
                }
                let attr = |key: &str| {
                    tag.attrs
                        .iter()
                        .find(|a| &*a.name.local == key)
                        .map(|a| a.value.trim())
                        .unwrap_or("")
                };
                let (key, val) = match name {
                    "body" => {
                        h.done = true;
                        return Continue;
                    }
                    "title" => {
                        h.inside = true;
                        return RawData(RawKind::Rcdata);
                    }
                    "script" => return RawData(RawKind::ScriptData),
                    "noscript" | "style" | "iframe" | "textarea" => {
                        return RawData(RawKind::Rawtext)
                    }
                    "link" => {
                        let rel = attr("rel").to_ascii_lowercase();
                        if rel
                            .split_ascii_whitespace()
                            .any(|r| r == "icon" || r == "apple-touch-icon")
                        {
                            ("icon".into(), attr("href"))
                        } else if rel == "canonical" {
                            ("canonical".into(), attr("href"))
                        } else {
                            return Continue;
                        }
                    }
                    "meta" => {
                        let k = if attr("property").is_empty() {
                            attr("name")
                        } else {
                            attr("property")
                        };
                        (k.to_ascii_lowercase(), attr("content"))
                    }
                    _ => return Continue,
                };
                if !val.is_empty() && val.len() <= 4096 && key.len() <= 64 && h.tags.len() < 128 {
                    h.tags.entry(key).or_insert_with(|| val.to_owned());
                }
            }
            _ => {}
        }
        Continue
    }
}
pub fn clean(s: &str, limit: usize) -> String {
    let mut text = s.split_whitespace().collect::<Vec<_>>().join(" ");
    text.retain(|c| {
        !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
    });
    if text.len() > limit {
        text.truncate(text.floor_char_boundary(limit))
    }
    text
}
pub fn extract(base: &Url, body: &[u8]) -> Metadata {
    let queue = BufferQueue::default();
    queue.push_back(String::from_utf8_lossy(body).as_ref().into());
    let parser = Tokenizer::new(Sink::default(), Default::default());
    let _ = parser.feed(&queue);
    parser.end();
    let head = parser.sink.0.into_inner();
    let first = |keys: &[&str]| {
        keys.iter()
            .find_map(|k| head.tags.get(*k).map(String::as_str))
    };
    let absolute = |s: &str| {
        base.join(s)
            .ok()
            .and_then(|v| super::parse(v.as_str()).ok())
            .map(String::from)
    };
    Metadata {
        title: clean(
            first(&["og:title", "twitter:title"]).unwrap_or(&head.title),
            256,
        ),
        description: clean(
            first(&["og:description", "twitter:description", "description"]).unwrap_or_default(),
            1024,
        ),
        site: clean(
            first(&["og:site_name", "twitter:site"]).unwrap_or_default(),
            128,
        ),
        canonical: first(&["canonical", "og:url"]).and_then(absolute),
        image: first(&[
            "og:image:secure_url",
            "og:image",
            "og:image:url",
            "twitter:image",
            "twitter:image:src",
        ])
        .and_then(absolute),
        icon: absolute(first(&["icon"]).unwrap_or("/favicon.ico")),
    }
}
