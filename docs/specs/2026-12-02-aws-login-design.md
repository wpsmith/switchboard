# Set up and sign in to AWS: spec (2026-12-02)

Design: [../designs/2026-12-02-aws-login.md](../designs/2026-12-02-aws-login.md), visual
[../designs/aws-login.html](../designs/aws-login.html). Section numbers are referenced from the plan and code
(`aws spec 3.2`). Extends the Setup checklist spec ([2026-12-01-setup-checklist-design.md](2026-12-01-setup-checklist-design.md)).

## 1. Rules

- Switchboard never reads or writes `~/.aws`, never runs `aws configure export-credentials`, and never logs, stores
  or puts in a Snapshot any credential or token. Allowed: profile names, SSO session names, regions, and the
  one-time code `aws sso login` prints.
- `aws` always runs with argv, never through a shell. A profile name must match `^[\w.@+][\w.@+-]*$`. Anything
  else is refused ("That isn't an AWS profile name."), so a name can't pass as an option.

## 2. `src/main/aws/cli.ts`

- `PROFILE`: the regex above. `checkProfile(p)` throws on a bad name.
- `signInNeeded(text): boolean`. True when the text has any of: `ExpiredToken`, `Token has expired`,
  `Token is expired`, `The SSO session associated with this profile`, `security token included in the request is expired`,
  `To refresh this SSO session run`. `classifySshError` uses it for `signed-out` (its own list goes).
- `profiles(runner): Promise<string[] | null>`. `aws configure list-profiles` → its lines, or null when aws
  isn't there or exits non-zero.
- `ssoSession(runner, profile): Promise<string | null>`. `aws configure get sso_session --profile p`, else
  `aws configure get sso_start_url --profile p`, else null. Each exits 1 when unset.
- `parseLogin(out): { code?: string; url?: string }`. `code`: `/Then enter the code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/`.
  `url`: the first line that is only an `https://` URL.
- `ssoLogin(profile, { spawn?, env?, signal, timeoutMs, onOutput })`. Spawns `aws sso login --profile p` with stdin
  ignored, reads stdout and stderr, and calls `onOutput(parseLogin(all))` when it changes. Resolves on exit 0. On
  any other exit it rejects with the last non-empty line, or `aws sso login exited with N`. Kills the process on
  abort or timeout (rejects "Signing in took too long." on timeout). A missing `aws` (ENOENT) rejects
  `NO_CLI = "The AWS CLI isn't installed. Install it in Settings → Setup."`.

## 3. Core

### 3.1 State

`Snapshot.awsSignIn?: AwsSignIn`, which is there from a sign-in's start until the next one:

```ts
export interface AwsSignIn {
  profile: string;
  state: 'running' | 'done' | 'failed';
  /** The one-time code, when the CLI printed one. */
  code?: string;
  /** There's a sign-in page to open again (the URL stays in main). */
  page?: boolean;
  error?: string;
  /** done: the machines that connected again, by label, and whether ask detection was reset. */
  reconnected?: string[];
  classifier?: boolean;
}
```

`BedrockAuth`'s profile variant gains `expired?: boolean`.

### 3.2 API (`CoreApi`, `CHANNELS`, FakeCore)

- `signIn(machine, mode: 'run' | 'copy' | 'setup')`. `run` signs in with the machine's profile (3.3). `copy`
  stays as it is. `setup` opens the user's terminal app running `aws configure sso --profile <p>`. A machine
  without `awsProfile` uses `default`, as its ProxyCommand does.
- `bedrockSignIn(mode: 'run' | 'setup')` does the same for Bedrock's profile (`bedrockAuth`). There's nothing to
  do with a key or with no profile: it rejects.
- `signInPage(what: 'open' | 'cancel')`. `open` opens the last sign-in's page in the browser (`shell.openExternal`
  through `deps.openUrl`). `cancel` aborts the running sign-in, and the state goes `failed` with "Cancelled.".
- `awsPlan(target: { machine: MachineId } | { bedrock: true }): Promise<AwsPlan>`:

```ts
export interface AwsPlan {
  profile: string | null;
  /** The AWS CLI is on PATH. */
  cli: boolean;
  /** The profile is in `aws configure list-profiles`. */
  exists: boolean;
  /** Its SSO session (or start URL), when it has one. */
  session: string | null;
  /** The other signed-out machines (labels) and expired Bedrock ('ask detection') on the same session or profile. */
  covers: string[];
}
```

### 3.3 Signing in

`awsSignIn(profile)`. One at a time: while one runs, a second call for the same profile waits for it, and one for
another profile rejects "Another AWS sign-in is running.". Through `ssoLogin` with a 5 min timeout, the state
updates `code`/`page` as they come. On success:

1. Every machine that is `signed-out`, whatever its profile, is checked (`checkMachine`), in parallel. The ones
   that come back `connected` are `reconnected`.
2. If Bedrock's auth is `expired`, `classifier.reset()` runs and `classifier: true`.
3. The state goes `done`. On failure it goes `failed` with the error, and `signIn`/`bedrockSignIn` reject with it.

The output is used only by `parseLogin`, never logged. The URL is kept in a private field until the next sign-in.

### 3.4 Bedrock expiry

`createClassifier` deps gain `onSignInNeeded?(profile: string)`. In `classify`'s catch, when Bedrock signs in by
profile and `signInNeeded(String(e?.message ?? e))`, it sets `expired` for that setup (keyed like `failedFor`). The
first time for a setup, it calls `onSignInNeeded(profile)`. `auth()` adds `expired: true`. `reset()` drops the
client, `failedFor`, and `expired`. A call that succeeds clears `expired` too.

Core's `bedrockSignInNeeded(profile)` sends one notification per outage ("Ask detection", "AWS sign-in for
profile X expired. Asks are found by rules only until you sign in.", `event: 'machine'`, no session; its Open
navigates to Model settings with `NavigateTo.view: 'asks'`) and emits a
Snapshot. The outage ends when a sign-in succeeds or `expired` is gone.

## 4. Setup rows (`src/main/setup/`)

`SetupId` gains `'aws' | 'awsAuth'`. `SetupDeps.awsProfiles?(): { profile, who }[]` returns the profiles in use and who uses
each: the `awsProfile` of every enabled machine (its label), plus Bedrock's profile (`Bedrock`) when Bedrock signs in
with one. In index.ts that's
Core's snapshot.

### 4.1 `aws`: the AWS CLI

- Detect: `aws --version` → `^aws-cli/(\S+)` (`detect.ts` gains the tool).
- Managed when `realpath(found)` equals managed.json's `aws.path` (`~/.local/share/aws-cli/aws`) and the hashes
  match.
- Rows: not found → missing (install), or blocked by the command folder. Found and newer → update with action
  `update` when managed, else the how-to note: under `/opt/homebrew/` "Run `brew upgrade awscli`.", otherwise
  the generic "Update it the way you installed it." (the AWS CLI v2 has no self-update command). Else done.
- Source, `awsSource()`. GET `https://raw.githubusercontent.com/aws/aws-cli/v2/CHANGELOG.rst` with
  `Range: bytes=0-2047`, and the first line matching `^\d+\.\d+\.\d+$` is the version. The URL is
  `https://awscli.amazonaws.com/AWSCLIV2-<v>.pkg`, and its size comes from a `Range: bytes=0-0` GET's
  `Content-Range` total. The result is `{ version, url, size, sha256: '', verify: { pkgTeamId: '94KV3E626L' } }`.
  `ALLOW` (downloads) gains only `https://awscli.amazonaws.com`; the CHANGELOG comes through `BASE`, so
  raw.githubusercontent.com isn't a download origin.
- `download`: an empty `sha256` skips the hash comparison. Only `awsSource` makes one, as the pkg's signature is
  its check.
- `installAws(ctx, source, signal, onProgress)`, in a scratch folder:
  1. `target(ctx, 'aws')` must be free or managed. `~/.local/share/aws-cli` must not exist unless it's the managed
     install. Otherwise "… already exists and Switchboard didn't put it there. Nothing was changed."
  2. Download to `AWSCLIV2.pkg`, capped at `size`.
  3. `verifyPkg`: `pkgutil --check-signature <pkg>` exits 0. Its output has
     `Notarization: trusted by the Apple notary service`, and its first `1. Developer ID Installer: … (<team>)` line
     names the team. Then `spctl -a -vv -t install <pkg>` exits 0 with `source=Notarized Developer ID` and
     `(<team>)` in its output. Failure: "The AWS CLI's signature didn't check out: <first line>". Nothing is
     installed.
  4. `mkdir -p ~/.local/share`, then write `choices.xml` (`customLocation` = that folder) in the scratch folder.
     Run `installer -pkg <pkg> -target CurrentUserHomeDirectory -applyChoiceChangesXML <choices.xml>`, 10 min.
     Non-zero: "The AWS CLI installer failed: <last line>".
  5. Run `~/.local/share/aws-cli/aws --version`. It must parse, or "The installed AWS CLI didn't run on this Mac."
  6. Symlink `<toolDir>/aws` → `…/aws-cli/aws` and `<toolDir>/aws_completer` → `…/aws-cli/aws_completer`
     (replacing only links that already point there), then record `aws` in managed.json with the real path.
- Plan note: "Downloads AWS CLI <v>, <size>, from awscli.amazonaws.com. Checks AWS's signature and Apple's
  notarization. Installs it for you only in `~/.local/share/aws-cli`, with `aws` in <dir>." Details: Latest,
  File, Checked by, Runs, Goes to (as in the visual). The progress step `verify` reads "Check signature" for `aws`.

### 4.2 `awsAuth`: AWS sign-in

- Shown only when `awsProfiles()` isn't empty.
- No AWS CLI → blocked "Needs the AWS CLI first".
- `profiles()` fails → failed with "Couldn't list the AWS profiles: `aws configure list-profiles` failed.".
- Some profiles missing → missing, action `terminal`, note "<who> uses the profile `<p>`, which doesn't exist yet.
  Set up opens Terminal running `aws configure sso --profile <p>`." (the first missing one). Label: **Set up**.
- Otherwise done, with `version` = the profiles, comma-separated.
- `act('awsAuth')` opens the terminal with `['aws', 'configure', 'sso', '--profile', p]`. The renderer's 5 s
  re-check while the row is `you` doesn't apply: the check on window focus picks up the new profile.

### 4.3 Renderer

The group is `['AWS', 'for remote machines and Bedrock, optional', ['aws', 'awsAuth']]`. `aws` cancels. Names:
"AWS CLI", "AWS sign-in". Whys: "Remote machines connect through AWS SSM, and Bedrock signs in with an AWS
profile." / "The AWS profiles your machines and Bedrock use.".

## 5. Renderer: sign-in

- **Sign-in dialog** (`signin-dialog.ts`): on open it calls `awsPlan({ machine })` and draws:
  - no CLI: "The AWS CLI isn't installed." with **Install the AWS CLI**, which navigates to Setup;
  - profile missing: "Profile X doesn't exist on this Mac yet." with **Set up AWS sign-in** (`signIn(m, 'setup')`)
    and **Check again**;
  - otherwise the command, the covers line ("Profile X, SSO session S. This sign-in also covers A and ask
    detection."), and **Sign in to AWS** (run) and **Copy the command** (copy).
  - While `snapshot().awsSignIn` is running for this profile: "Finish signing in in your browser.", the code with
    **Copy code** when there is one, **Open the page again** when `page`, and **Cancel**. When done: the
    reconnected line. When failed: the error with **Try again**. The status region keeps focus across redraws.
- **Model settings** (`ask-detection.ts` `bedrockPart`): when `bedrockAuth.expired`, it shows an alert box "AWS
  sign-in for profile X expired. Ask detection is rules only until you sign in." with **Sign in to AWS**
  (`bedrockSignIn('run')`), and the same running/done/failed lines as the dialog.
- The machine ask, sidebar notice, tray and notification keep opening the dialog, as before.

## 6. Tests

- Unit `tests/unit/aws/cli.test.ts`. A stub `aws` shell script in a temp bin folder, on PATH, with a temp `HOME`,
  `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE`. It lists `[profile …]` from the temp config, answers
  `configure get`, and for `sso login` prints the device-code text and exits per an env var. Covers `profiles`,
  `ssoSession`, `parseLogin`, `ssoLogin` (code, success, failure line, cancel, ENOENT), `signInNeeded`, and the
  profile check.
- Unit `tests/unit/core.test.ts`: `signIn` run → every signed-out machine checked, `reconnected`, classifier reset;
  `bedrockSignInNeeded` notifies once; `awsPlan` covers; one sign-in at a time.
- Unit `tests/unit/asks/classifier.test.ts`: an SSO error sets `expired` and calls `onSignInNeeded` once; `reset`
  clears it.
- Unit `tests/unit/setup/aws.test.ts`: `awsSource` from fixtures; `verifyPkg` accepts good output and refuses a
  wrong team or no notarization; `installAws` with a fake runner (argv, refuses a folder that isn't ours, links,
  records). It doesn't run `installer` for real, which would install onto this Mac. The checklist rows for `aws`
  and `awsAuth`.
- e2e `tests/e2e/aws-signin.spec.ts` (FakeCore): signed-out machine → Sign in to AWS → running with code →
  reconnected; Bedrock expired in Model settings → Sign in → expired gone; Setup's AWS rows.
