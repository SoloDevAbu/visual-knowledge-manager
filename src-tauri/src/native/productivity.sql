CREATE TABLE IF NOT EXISTS productivity_session (
    id INTEGER PRIMARY KEY CHECK(id=1),
    data TEXT NOT NULL CHECK(length(data)<=16384)
);
