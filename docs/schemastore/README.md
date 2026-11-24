# Submitting Switchboard's schemas to schemastore.org

Not submitted. Opening the pull request is the first user's call.

The schemas are generated from the settings registry and the command registry (`settingsJsonSchema` and `keybindingsJsonSchema` in `src/main/config/schema.ts`). The copies to submit are `resources/schemas/switchboard-settings.json` and `resources/schemas/switchboard-keybindings.json`. To refresh them, run `UPDATE_SCHEMAS=1 npx vitest run tests/unit/config/json-schemas.test.ts`.

A pull request to [SchemaStore/schemastore](https://github.com/SchemaStore/schemastore) adds these files:

| This repo | schemastore |
|---|---|
| `resources/schemas/switchboard-settings.json` | `src/schemas/json/switchboard-settings.json` |
| `resources/schemas/switchboard-keybindings.json` | `src/schemas/json/switchboard-keybindings.json` |
| `docs/schemastore/test/switchboard-settings/settings.json` | `src/test/switchboard-settings/settings.json` |
| `docs/schemastore/test/switchboard-keybindings/keybindings.json` | `src/test/switchboard-keybindings/keybindings.json` |
| the two entries in `catalog-entry.json` | added to `src/api/json/catalog.json`, in alphabetical order |

Run `node ./cli.js check --schema-name=switchboard-settings.json` (and the keybindings one) in that repo before you open the pull request.

The keybindings schema lists the built-in commands. A command added later fails the copy's unit test until the copy is refreshed. After that, the copy on schemastore needs a follow-up pull request. The app itself always uses the schema it makes live, so it never waits on schemastore.
