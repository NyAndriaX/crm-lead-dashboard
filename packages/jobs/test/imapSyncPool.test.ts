import { test } from "node:test";
import assert from "node:assert/strict";
import { ingestConcurrency, runPool, seenUidsFor } from "../src/imapSync";

test("runPool traite tous les éléments sans dépasser la concurrence demandée", async () => {
  let actifs = 0;
  let maxActifs = 0;
  const traites: number[] = [];
  await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    actifs++;
    maxActifs = Math.max(maxActifs, actifs);
    await new Promise((r) => setTimeout(r, 15));
    traites.push(n);
    actifs--;
  });
  assert.deepEqual([...traites].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(maxActifs, 3);
});

test("runPool : liste vide et concurrence supérieure au nombre d'éléments", async () => {
  await runPool([], 3, async () => assert.fail("ne doit pas être appelé"));
  const vus: string[] = [];
  await runPool(["a", "b"], 5, async (x) => {
    vus.push(x);
  });
  assert.deepEqual(vus.sort(), ["a", "b"]);
});

test("runPool : un traitement lent ne bloque pas les suivants", async () => {
  const fin: string[] = [];
  await runPool(["lent", "r1", "r2"], 2, async (x) => {
    await new Promise((r) => setTimeout(r, x === "lent" ? 60 : 5));
    fin.push(x);
  });
  assert.deepEqual(fin, ["r1", "r2", "lent"]);
});

test("ingestConcurrency : défaut 3, borné entre 1 et 6", () => {
  const ancien = process.env.IMAP_INGEST_CONCURRENCY;
  try {
    delete process.env.IMAP_INGEST_CONCURRENCY;
    assert.equal(ingestConcurrency(), 3);
    process.env.IMAP_INGEST_CONCURRENCY = "0";
    assert.equal(ingestConcurrency(), 1);
    process.env.IMAP_INGEST_CONCURRENCY = "99";
    assert.equal(ingestConcurrency(), 6);
    process.env.IMAP_INGEST_CONCURRENCY = "abc";
    assert.equal(ingestConcurrency(), 3);
    process.env.IMAP_INGEST_CONCURRENCY = "2";
    assert.equal(ingestConcurrency(), 2);
  } finally {
    if (ancien === undefined) delete process.env.IMAP_INGEST_CONCURRENCY;
    else process.env.IMAP_INGEST_CONCURRENCY = ancien;
  }
});

test("seenUidsFor : un ensemble par compte et par UIDVALIDITY, conservé entre deux appels", () => {
  const a = seenUidsFor("compte-a", "1");
  a.add(42);
  assert.ok(seenUidsFor("compte-a", "1").has(42));
  assert.ok(!seenUidsFor("compte-a", "2").has(42)); // UIDVALIDITY changé : les UID ne valent plus
  assert.ok(!seenUidsFor("compte-b", "1").has(42));
});

test("seenUidsFor : l'ensemble reste borné (les plus anciens UID sont oubliés)", () => {
  const s = seenUidsFor("compte-borne", "1");
  for (let i = 1; i <= 5200; i++) s.add(i);
  const apres = seenUidsFor("compte-borne", "1");
  assert.ok(apres.size <= 5000);
  assert.ok(apres.has(5200));
  assert.ok(!apres.has(1));
});
