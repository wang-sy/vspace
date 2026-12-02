// Download beside the installed file so a failed transfer keeps the previous skill intact.
export function skillInstallCommand(url: string): string {
  const quotedUrl = "'" + url.replaceAll("'", "'\\''") + "'";
  return [
    '(set -e',
    'dir="$HOME/.agents/skills/vspace"',
    'mkdir -p "$dir"',
    'tmp=$(mktemp "$dir/.SKILL.md.XXXXXX")',
    'trap \'rm -f "$tmp"\' 0',
    'curl -fsSL ' + quotedUrl + ' -o "$tmp"',
    'grep -qx "name: vspace" "$tmp" || { echo "下载内容不是 VSpace Skill" >&2; exit 1; }',
    'mv -f "$tmp" "$dir/SKILL.md")',
  ].join('; ');
}
