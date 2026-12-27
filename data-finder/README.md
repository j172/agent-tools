# data-finder

Search the [data.gov.tw](https://data.gov.tw) dataset catalogue in normal words. Node, no dependencies.

```sh
node data-finder/finder.mjs find 敬老卡
node data-finder/finder.mjs find 台北市 公廁 --limit 10 --check
node data-finder/finder.mjs check 156982 147523
node data-finder/finder.mjs refresh                      # download the catalogue now
node data-finder/finder.mjs refresh --from catalog.csv   # index a copy you already have
```

Each result shows agency, licence, metadata update time, frequency, format, freshness mark and the dataset page.

- The first `find` downloads the official catalogue export once. After 7 days the next `find` downloads it again; if that fails, the old copy is used, its date is printed, and the download is retried after a day. No scheduled task is needed.
- The index lives in `~/.cache/data-finder` (or `DATA_FINDER_DIR`), never in a repository. Contact names and phone numbers are not indexed.
- `freshness` compares the catalogue's metadata update time with the stated frequency (`ok`, `late`, `unknown`). It does not prove the data file changed.
- Links are checked only with `--check` or `check`: one request per dataset, at least 2 s apart.
- Add everyday words to `synonyms.json`.

Test: `node --max-old-space-size=512 --test data-finder/finder.test.mjs`
