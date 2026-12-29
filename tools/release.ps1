# One release: all the tests, res\version.h, a "Release X.Y.Z" commit, the tag in this repo and in pro\ (the pro tag is what
# builds and publishes the installer), then waits for that run and checks the release has its files.
#   powershell -File tools\release.ps1 [-Version 0.4.87] [-Check]
# The ui\whatsnew.js entry for the version is written by hand first (en, ru, fr); the script only checks it is on top.
# -Check: every check but the tests (3 minutes), then stops before anything is changed.
param([string]$Version = '', [switch]$Check)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $root
function Fail([string]$m) { Write-Output "release: $m"; exit 1 }
function Invoke-Git { & git @args; if ($LASTEXITCODE) { Fail "git $($args -join ' ') failed" } }

$verFile = 'res\version.h'
$h = [IO.File]::ReadAllText((Join-Path $root $verFile))
if ($h -notmatch 'HAKU_VER_STR\s+"(\d+)\.(\d+)\.(\d+)"') { Fail "no version in $verFile" }
$cur = [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])"
if (-not $Version) { $Version = "$($cur.Major).$($cur.Minor).$($cur.Build + 1)" }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { Fail "version '$Version' is not X.Y.Z" }
$v = [version]$Version
if ($v -le $cur) { Fail "$Version is not after $cur" }
$tag = "v$Version"

# where things stand: the release branch, nothing but the version and whatsnew changed, the tag nowhere yet, pro\ there and clean
if ((git rev-parse --abbrev-ref HEAD) -ne 'main') { Fail 'not on main' }
$dirty = @(git status --porcelain | Where-Object { $_ -notmatch '^.. (res/version\.h|ui/whatsnew\.js)$' })
if ($dirty.Count) { Fail ("other changes first:`n" + ($dirty -join "`n")) }
if (git tag -l $tag) { Fail "$tag is already here" }
if (git ls-remote --tags origin $tag) { Fail "$tag is already on origin" }
if (-not (Test-Path 'pro\.git')) { Fail 'pro\ is missing: the release is built there' }
if (git -C pro status --porcelain) { Fail 'pro\ has changes not committed' }
if ((git -C pro rev-parse --abbrev-ref HEAD) -ne 'main') { Fail 'pro\ is not on main' }
if (git -C pro tag -l $tag) { Fail "$tag is already in pro\" }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Fail 'gh is not installed' }

# the version's "what's new" is the first entry, in each language
$wn = [IO.File]::ReadAllText((Join-Path $root 'ui\whatsnew.js'))
$i = $wn.IndexOf('const WHATSNEW = [')
if ($i -lt 0) { Fail 'ui\whatsnew.js: no WHATSNEW list' }
$m = [regex]::Match($wn.Substring($i), "\{\s*v:\s*'([^']+)'([\s\S]*?)(?=\{\s*v:\s*'|\];)")
if (-not $m.Success -or $m.Groups[1].Value -ne $Version) { Fail "ui\whatsnew.js: the first entry is not $Version; write it first (en, ru, fr)" }
foreach ($l in 'en', 'ru', 'fr') { if ($m.Groups[2].Value -notmatch "\b${l}:\s*\[\s*'") { Fail "ui\whatsnew.js: $Version has no '$l' text" } }

Write-Output "release: $cur -> $Version"
# the OpenRGB haku sets up against the newest there is: only said, a new one is tried with haku before it goes in
$orgb = [regex]::Match([IO.File]::ReadAllText((Join-Path $root 'src\openrgb_app.c')), 'ORGB_VER\s+"([^"]+)"').Groups[1].Value
try { $new = (Invoke-RestMethod 'https://codeberg.org/api/v1/repos/OpenRGB/OpenRGB/releases/latest' -TimeoutSec 15).tag_name -replace '^release_', '' } catch { $new = '' }
Write-Output $(if (-not $new) { "release: OpenRGB $orgb is set up; its newest version could not be asked" } elseif ($new -ne $orgb) { "release: OpenRGB $new IS OUT, haku still sets up $orgb (src\openrgb_app.c)" } else { "release: OpenRGB $orgb is the newest" })
if ($Check) { Write-Output 'release: checks passed, nothing changed (-Check; the tests are run by the release itself)'; exit 0 }

# all the tests, the UI ones in one row as GitHub runs them: run in parts they hid what broke the 0.4.117 build, and a tag
# that does not build is a version lost. The core ones beside them
Write-Output 'release: tests'
$log = Join-Path $env:TEMP 'haku-release'
$core = Start-Process cmd -ArgumentList '/c', 'tools\sim\run-tests.cmd' -RedirectStandardOutput "$log-core.log" -NoNewWindow -PassThru
$null = $core.Handle   # without it ExitCode stays empty
powershell -NoProfile -ExecutionPolicy Bypass -File tools\sim\ui-tests.ps1 -Port 8831 > "$log-ui.log"
$ui = $LASTEXITCODE
$core.WaitForExit()
if ($core.ExitCode) { Select-String -Path "$log-core.log" -Pattern 'FAIL', 'error' | Select-Object -First 20 -ExpandProperty Line; Fail "the core tests failed ($log-core.log)" }
if ($ui) { Select-String -Path "$log-ui.log" -Pattern 'FAIL', 'failed', 'never finished' | Select-Object -First 20 -ExpandProperty Line; Fail "the UI tests failed ($log-ui.log)" }
Write-Output 'release: tests passed'

$n = "$($v.Major),$($v.Minor),$($v.Build),0"
$h = $h -replace 'HAKU_VER_NUM\s+[\d,]+', "HAKU_VER_NUM   $n" -replace 'HAKU_VER_STR\s+"[^"]*"', "HAKU_VER_STR   `"$Version`"" -replace 'HAKU_VER_WSTR\s+L"[^"]*"', "HAKU_VER_WSTR  L`"$Version`""
[IO.File]::WriteAllText((Join-Path $root $verFile), $h)

Invoke-Git add -- res/version.h ui/whatsnew.js
Invoke-Git -c user.name=haku -c user.email=316277268+hxkune@users.noreply.github.com commit -q -m "Release $Version" -m 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>'
Invoke-Git tag $tag
Invoke-Git push -q origin main $tag
Invoke-Git -C pro push -q origin main   # pro's main carries the tag's commit too, not only the tag
Invoke-Git -C pro tag $tag
Invoke-Git -C pro push -q origin $tag
Write-Output "release: $tag pushed here and in pro\; waiting for the build"

# the pro run for the tag: it can take a minute to show, and may sit queued for minutes
$run = $null
for ($t = 0; $t -lt 20 -and -not $run; $t++) {
  Start-Sleep 15
  $run = gh run list -R hxkune/haku-control-pro --workflow release.yml --branch $tag -L 1 --json databaseId -q '.[0].databaseId'
}
if (-not $run) { Fail "no pro run for $tag after 5 min; if it never starts: gh workflow run release.yml -R hxkune/haku-control-pro --ref $tag -f tag=$tag" }
# asked again until it is over: a lost connection ended "gh run watch" with an error while the build went on (0.4.111)
$end = (Get-Date).AddHours(1); $r = ''
while ($r -notlike 'completed *' -and (Get-Date) -lt $end) { Start-Sleep 30; try { $r = "$(gh run view $run -R hxkune/haku-control-pro --json status,conclusion -q '.status,.conclusion' 2>$null)" } catch { $r = '' } }
if ($r -ne 'completed success') { Fail "the pro run failed: gh run view $run -R hxkune/haku-control-pro --log-failed" }
$assets = (gh release view $tag -R hxkune/haku-control --json assets -q '.assets[].name') -join ', '
if ($LASTEXITCODE -or $assets -notmatch 'haku-control-setup\.exe') { Fail "$tag built, but the release has no installer: $assets" }
Write-Output "release: $tag published ($assets)"
