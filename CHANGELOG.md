# Changelog

## 0.2.0

### Minor Changes

- c4b8792: Add `dotnet`, `maven` and `gradle` suite types plus JUnit XML / TRX import for any `command` suite, .NET (coverlet) and
  command-based coverage (e.g. JaCoCo), `sonar.properties` passthrough, and example projects for Express, API-only,
  .NET and Java. The Playwright `test` now wraps `page` instead of using an auto fixture, so API-only tests no longer
  launch a browser.

## 0.1.0

- Initial extraction of the Daymark quality framework into a config-driven package (`qa.config.mjs` + `qa` CLI).
- Environment variables renamed from `DAYMARK_*` to `QA_*`; state moved to `.qa-kit/`.
- ZAP required requests, performance journeys/servers and dashboard services are now project configuration.
