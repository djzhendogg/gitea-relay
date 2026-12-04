# 02: Публикация фичи в Gitea

**What to build:** Запуск создаёт родительскую issue на доске через Gitea MCP с проверкой пользователя.

**Blocked by:** 01: Запуск фичи и получение состояния через MCP.

Status: ready-for-human

Resolution: implemented

- [x] Настоящий адаптер Gitea MCP создаёт родительскую issue, размещает её во «Входящие» и возвращает ссылку через MCP.
- [x] Личность определяется по учётной записи Gitea; для управления требуется право записи; отказ не создаёт объектов.
- [x] Повторная доставка команды не создаёт дубликаты; автор и результат команды сохраняются.
- [x] Наблюдаемое состояние issues и колонок проверяется локальной заменой; поддержка целевой dev-сборки не объявляется без проверки на ней.

## Comments

Согласовано пользователем 4 декабря 2026 года. Источник: спецификация фичи gitea-opencode. Каждый сценарий проверяется через публичный MCP-интерфейс; реальные интеграции учитываются отдельно от тестовых замен.



## Implementation evidence

Implemented caller-scoped real HTTP MCP identity and repository permission verification, separate service-account publication, configured exact-nine-column Projects setup, and an independently supervised periodic publication worker. Snapshots persist parent internal ID, number, URL and Project mapping. Durable attempted intents plus paginated detail-marker reconciliation prevent duplicate parent creation after ambiguous responses; an absent marker after attempt reports uncertainty and requires human resolution rather than blindly recreating.

TDD evidence: public MCP test first failed missing adapter, then passed actual HTTP MCP stand-in publication; lost-response test failed at issue_write, then passed single-issue reconciliation; real PostgreSQL recovery test failed missing publication store operation, then passed restart/concurrent publisher locking; production CLI test failed fail-closed placeholder identity, then passed real MCP authentication plus independent worker after submitting client exit; column-sorting test failed all-zero sorting, then passed explicit Projects ordering. Final checks recorded after the complete suite below.

Target Gitea dev build and actual upstream MCP binary were unavailable. Stand-in compatibility is demonstrated against verified v1.13.0 tagged schemas, not claimed for the target installation. Fresh template-none or exact canonical board is required; unexpected default columns fail explicitly. Deployment requires HTTPS proxy topology outside localhost. Later role/scope functionality is not implemented here.

Verification: `npm run check` passed; `npm test` built successfully and passed all 14 tests across five files with real PostgreSQL enabled (`TEST_DATABASE_URL` on the approved local instance). `npm audit --json` reported zero vulnerabilities after pins Zod4.6.7 and Vitest5.1.2; Vitest3.2.7 alone retained critical transitive advisories. Source/diff whitespace check passed after normalizing EOFs. All four ticket acceptance boxes are implemented against the observable external boundary stand-in; target-host acceptance remains explicitly unclaimed.
