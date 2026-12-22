CREATE TABLE records(
    kind TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL,
    status TEXT NOT NULL, created REAL NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(kind,id)
);
CREATE INDEX by_owner ON records(kind,owner,created);
CREATE INDEX outstanding ON records(kind,status,created);
CREATE TABLE requests(scope TEXT, request TEXT, run TEXT, PRIMARY KEY(scope,request));
CREATE TABLE messages(session TEXT,ordinal INTEGER,run TEXT,role TEXT,content TEXT,assets TEXT,status TEXT,
    PRIMARY KEY(session,ordinal));
CREATE INDEX by_run ON messages(run,role);
CREATE TABLE events(run TEXT,seq INTEGER,body TEXT,PRIMARY KEY(run,seq));
