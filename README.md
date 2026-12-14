# rt03-p13-standins (fake test repo)

RT-03 test P13: cloud **stand-ins, not AWS**. Fake code and fake data only; no real customer data, no secrets.

- `lat.js`: GitHub REST latency for the Q10 call set (the token is passed in at run time, minted and revoked elsewhere).
- `image/rt03add-p1-engine.tar.gz`: P1's fake `check` engine image (`docker save`), pushed to
  `ghcr.io/abd-org-harn/rt03add-p13-engine` by `.github/workflows/push-image.yml`.
- `engine-run/`: cold pull and start of that image, with P1's fake Postgres schema and seed.

To be deleted at the end of RT-03.
