# Refresh Delay

Refresh Delay puts a countdown in front of sites or searches you choose. You can also block a search term permanently, or require flashcards or a typing test before opening a site.

## Set up the extension

1. Download the source ZIP for the version you want and extract it.
2. In your browser's extension manager, choose **Load unpacked** and select the folder that contains `manifest.json`.
3. Open Refresh Delay and select **Sites and searches**.

The extension uses Manifest V3. It needs access to sites so it can check navigation against your rules.

## Try a search rule

Add `hello` under **Search rules** and choose a 30-second countdown. Search for `hello world`. The wait page should count down before opening those results. Search for `weather` to check that other searches still work.

The term also matches `HELLO` and `helloworld`. For a phrase, enter the words with spaces. The extension treats `hello+world` and `hello%20world` in a query as `hello world`.

Choose a permanent block to keep the results closed. You can edit or delete the rule on the same page.

## How rules interact

- A permanent search block takes priority over countdowns.
- If multiple timers match, the longest countdown applies.
- A search countdown still applies when you pause a site rule.
- If a site requires a quiz or typing test, complete it before the search countdown.

## Coverage and privacy

Refresh Delay checks common search fields in URLs across sites. It matches the query you submit. It does not inspect the text of individual results. A site that uses a recognized field for something else can also trigger a rule.

The extension can redirect matching requests before the results page loads. It also checks changes to the URL on an open page. In that case, the site may already have received the query. This extension cannot guarantee that a search stays private or that it catches every results page.

Rules and imported flashcards stay in local extension storage. Refresh Delay does not keep a search history or send your terms to an external service.

## Run the tests

Use Node.js 22 or later in the project directory.

```sh
node --test test-matching.js test-challenges.js test-parser.js test-pause.js test-search.js
```
