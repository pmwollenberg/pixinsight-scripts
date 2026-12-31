# PixInsight scripts

Scripts for [PixInsight](https://pixinsight.com/) 1.9.4 or later, installed and updated by PixInsight's own updater.

| Script | What it does |
| --- | --- |
| FaintDetail | Brings out faint nebula in noisy images such as OIII and SII |

## Install

1. In PixInsight, choose **Resources > Updates > Manage Repositories**, then **Add**.
2. Enter this address, then click OK:

   ```
   https://raw.githubusercontent.com/pmwollenberg/pixinsight-scripts/main/
   ```
3. Choose **Resources > Updates > Check for Updates** and apply the update.
4. Quit PixInsight and let the updater finish. The scripts are then under **Script > Utilities**.

The scripts and this repository are not signed, so PixInsight asks for confirmation before it downloads them. If it refuses,
turn on "Allow unsigned update repositories" and "Allow execution of unsigned scripts" in the Security preferences. Both are
on by default.

## Release a new version

1. Replace the file in `scripts/` and raise the version number inside it.
2. Run `python3 tools/build.py`. It writes the package and `updates.xri`.
3. Commit all changed files to `main`. PixInsight offers the new version the next time it checks.
