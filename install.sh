#!/usr/bin/env bash
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Install (or update) the Prompt Vault desklet, standalone app, icons, menu entry,
# optional login autostart, and CLI helpers for the current user.
set -euo pipefail

UUID="prompt-vault@alex"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="${REPO_ROOT}/${UUID}"
DEST_DIR="${HOME}/.local/share/cinnamon/desklets"
DEST="${DEST_DIR}/${UUID}"
BIN_DIR="${HOME}/.local/bin"
ICON_NAME="prompt-vault"
INSTALL_SHORTCUTS=1
INSTALL_AUTOSTART=1

usage() {
  cat <<'EOF'
Usage: ./install.sh [--no-shortcuts] [--no-autostart] [--autostart]

  Installs the desklet (symlink), standalone app launcher, icons, menu entry,
  login autostart (default on), paste keys Super+Ctrl+1–9 (default on),
  and CLI tools into ~/.local.

  --no-shortcuts   Skip registering paste keys (you can turn them on in the app).
  --autostart      Install login autostart (default).
  --no-autostart   Skip login autostart (or remove an existing one).
  --shortcuts      Force-register paste keys (default already on).
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --shortcuts) INSTALL_SHORTCUTS=1 ;;
    --no-shortcuts) INSTALL_SHORTCUTS=0 ;;
    --autostart) INSTALL_AUTOSTART=1 ;;
    --no-autostart) INSTALL_AUTOSTART=0 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

if [[ ! -f "${SRC}/metadata.json" ]]; then
  echo "error: ${SRC}/metadata.json not found. Run this script from the repo." >&2
  exit 1
fi

mkdir -p "${DEST_DIR}" "${BIN_DIR}"

# Replace any previous install (symlink or copied directory).
if [[ -L "${DEST}" || -e "${DEST}" ]]; then
  rm -rf "${DEST}"
fi
ln -s "${SRC}" "${DEST}"

for script in prompt-vault-copy prompt-vault-hotkey prompt-vault-setup-shortcuts prompt-vault; do
  src="${REPO_ROOT}/bin/${script}"
  if [[ ! -f "${src}" ]]; then
    echo "error: missing ${src}" >&2
    exit 1
  fi
  chmod +x "${src}"
  ln -sf "${src}" "${BIN_DIR}/${script}"
done

# ---- Icons (hicolor) -------------------------------------------------------
ICON_SRC="${REPO_ROOT}/share/icons/hicolor"
ICON_DEST="${HOME}/.local/share/icons/hicolor"
if [[ -d "${ICON_SRC}" ]]; then
  mkdir -p "${ICON_DEST}"
  # Copy every rendered size / @2 / scalable / symbolic apps icon.
  while IFS= read -r -d '' src_file; do
    rel="${src_file#${ICON_SRC}/}"
    dest_file="${ICON_DEST}/${rel}"
    mkdir -p "$(dirname "${dest_file}")"
    install -m 644 "${src_file}" "${dest_file}"
  done < <(find "${ICON_SRC}" \( -name 'prompt-vault.png' -o -name 'prompt-vault.svg' -o -name 'prompt-vault-symbolic.svg' -o -name 'prompt-vault-symbolic.png' \) -print0)

  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "${ICON_DEST}" >/dev/null 2>&1 || true
  fi
  if command -v xdg-icon-resource >/dev/null 2>&1; then
    # Ensure 48/128/256 are registered for older menus.
    for sz in 48 128 256; do
      png="${ICON_DEST}/${sz}x${sz}/apps/${ICON_NAME}.png"
      if [[ -f "${png}" ]]; then
        xdg-icon-resource install --novendor --size "${sz}" "${png}" "${ICON_NAME}" >/dev/null 2>&1 || true
      fi
    done
  fi
fi

# ---- Desktop launcher (menu) -----------------------------------------------
APP_DIR="${HOME}/.local/share/applications"
mkdir -p "${APP_DIR}"
DESKTOP_SRC="${REPO_ROOT}/share/applications/prompt-vault.desktop"
DESKTOP_DEST="${APP_DIR}/prompt-vault.desktop"
if [[ -f "${DESKTOP_SRC}" ]]; then
  # Absolute Exec so PATH quirks at login never miss the binary.
  {
    sed -e "s|^Exec=.*|Exec=${BIN_DIR}/prompt-vault|" \
        -e "s|^Icon=.*|Icon=${ICON_NAME}|" \
        "${DESKTOP_SRC}"
  } > "${DESKTOP_DEST}"
  chmod 644 "${DESKTOP_DEST}"
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${APP_DIR}" >/dev/null 2>&1 || true
fi

# ---- Login autostart -------------------------------------------------------
AUTOSTART_DIR="${HOME}/.config/autostart"
AUTOSTART_DEST="${AUTOSTART_DIR}/prompt-vault.desktop"
AUTOSTART_SRC="${REPO_ROOT}/share/autostart/prompt-vault.desktop"
if [[ "${INSTALL_AUTOSTART}" -eq 1 ]]; then
  mkdir -p "${AUTOSTART_DIR}"
  if [[ -f "${AUTOSTART_SRC}" ]]; then
    sed -e "s|^Exec=.*|Exec=${BIN_DIR}/prompt-vault|" \
        -e "s|^Icon=.*|Icon=${ICON_NAME}|" \
        "${AUTOSTART_SRC}" > "${AUTOSTART_DEST}"
  else
    # Fallback if template missing
    cat > "${AUTOSTART_DEST}" <<EOF
[Desktop Entry]
Type=Application
Name=Prompt Vault
Comment=Start Prompt Vault at login
Exec=${BIN_DIR}/prompt-vault
Icon=${ICON_NAME}
Terminal=false
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=3
EOF
  fi
  chmod 644 "${AUTOSTART_DEST}"
else
  rm -f "${AUTOSTART_DEST}"
fi

echo "Installed Prompt Vault:"
echo "  Desklet:   ${DEST} -> ${SRC}"
echo "  App:       ${BIN_DIR}/prompt-vault"
echo "  Icon:      ${ICON_NAME}  (~/.local/share/icons/hicolor/…)"
echo "  Menu:      ${DESKTOP_DEST}"
if [[ "${INSTALL_AUTOSTART}" -eq 1 ]]; then
  echo "  Autostart: ${AUTOSTART_DEST}  (starts ~3s after login)"
else
  echo "  Autostart: off"
fi
echo "  CLI:       ${BIN_DIR}/prompt-vault-copy"
echo "             ${BIN_DIR}/prompt-vault-hotkey"
echo "             ${BIN_DIR}/prompt-vault-setup-shortcuts"
echo
echo "Next:"
echo "  • Open:           prompt-vault   (or the menu / Start menu)"
echo "  • Paste anywhere: Super+Ctrl+1–9  (works with the app closed)"
echo "  • Assign a key:   Edit a prompt → pick slot 1–9"
if [[ "${INSTALL_SHORTCUTS}" -eq 0 ]]; then
  echo "  • Turn on keys:   open the app (it offers one button) or: prompt-vault-setup-shortcuts"
fi
echo "  • Disable login:  ./install.sh --no-autostart"

if [[ "${INSTALL_SHORTCUTS}" -eq 1 ]]; then
  echo
  if "${BIN_DIR}/prompt-vault-setup-shortcuts"; then
    :
  else
    echo "warning: paste keys were not registered. Open Prompt Vault and tap “Turn on paste keys”." >&2
  fi
fi
