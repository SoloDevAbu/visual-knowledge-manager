use visual_knowledge_manager::storage::Store;
#[test]
fn optional_preferences_survive_restart_and_reject_unsafe_palette_indices() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let mut p = db.preferences().unwrap();
    assert!(p.layout.appearance.is_none());
    p.layout.appearance = serde_json::from_value(serde_json::json!({
    "system":true,"compact":true,"large":true,"reduced":true,"grid":false,"right":true,
    "accent":1,"paper":2,"card":5,"wire":3,"route":2
    }))
    .unwrap();
    let saved = db.save(&p).unwrap();
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(saved, db.preferences().unwrap());
    let mut invalid = saved.clone();
    invalid.layout.appearance.as_mut().unwrap().card = 6;
    assert!(db.save(&invalid).is_err());
    assert_eq!(saved, db.preferences().unwrap());
}
