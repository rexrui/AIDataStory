#!/usr/bin/env bash
set -euo pipefail
umask 0027
export LC_ALL=C.UTF-8
readonly work=/work max_pdf=26214400

pdf_ready() {
  local path="$1" bytes
  [[ -f "$path" && ! -L "$path" ]] || return 1
  bytes="$(stat -c %s -- "$path")" || return 1
  [[ "$bytes" -ge 5 && "$bytes" -le "$max_pdf" && "$(head -c 5 -- "$path")" == '%PDF-' ]]
}

[[ -f "$work/pending" && ! -L "$work/pending" ]] || exit 0
[[ "$#" -eq 1 ]] || exit 1
if [[ "$1" == finish ]]; then
  # ExecStopPost also runs if LibreOffice times out, is OOM killed or fails
  # before writing a result. Publish the terminal state before dropping pending.
  trap 'rm -f -- "$work/pending"' EXIT
  if ! pdf_ready "$work/result.pdf"; then
    rm -f -- "$work/result.pdf"
    (set -o noclobber; printf 'conversion failed\n' > "$work/error") || :
  fi
  for extension in ppt pptx doc docx xls xlsx pdf; do
    rm -f -- "$work/input.$extension"
  done
  exit 0
fi
[[ "$1" == run ]] || exit 1

input=
for extension in ppt pptx doc docx xls xlsx; do
  candidate="$work/input.$extension"
  if [[ -f "$candidate" && ! -L "$candidate" ]]; then
    [[ -z "$input" ]] || exit 1
    input="$candidate"
  fi
done
[[ -n "$input" ]] || exit 1
if [[ -x /usr/bin/libreoffice ]]; then
  soffice=/usr/bin/libreoffice
elif [[ -x /usr/bin/soffice ]]; then
  soffice=/usr/bin/soffice
else
  exit 1
fi

scratch="$(mktemp -d /tmp/ads-preview.XXXXXXXX)"
trap 'find -P "$scratch" -depth -delete' EXIT
mkdir -p -- "$scratch/profile/user" "$scratch/home" "$scratch/tmp"
export HOME="$scratch/home" TMPDIR="$scratch/tmp"
printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>2</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Writer/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>2</value></prop>
  </item>
</oor:items>' > "$scratch/profile/user/registrymodifications.xcu"

timeout -k 3 45s "$soffice" "-env:UserInstallation=file://$scratch/profile" \
  --headless --nologo --nodefault --norestore --convert-to pdf --outdir "$work" "$input" >/dev/null 2>&1
pdf_ready "$work/input.pdf"
chmod 0640 -- "$work/input.pdf"
mv -fT -- "$work/input.pdf" "$work/result.pdf"
