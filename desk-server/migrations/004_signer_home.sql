-- Which running copy of the desk may sign. With several copies on one database (a laptop and a cloud host),
-- only the copy named here sends; every other copy refuses before any key is used. No row = no restriction.
CREATE TABLE signer_home (
  only_one   boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  instance   text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
