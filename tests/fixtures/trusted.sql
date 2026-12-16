-- Test-only trusted return address for the made-up AI app in
-- tests/helpers/oauth.js. Loaded into the test template after seed.sql.
-- Never part of a migration: the live site trusts only Claude's addresses.
insert into ai_trusted_redirects (redirect_uri, label) values ('https://ai-app.example/callback', 'Test AI app');
