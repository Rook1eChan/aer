#!/bin/sh
set -eu

PIPI_GITHUB_REPO="${PIPI_GITHUB_REPO:-Rook1eChan/pipi}"
PIPI_VERSION="${PIPI_VERSION:-}"
PIPI_FORCE="${PIPI_FORCE:-0}"
PIPI_INSTALL_DIR="${PIPI_INSTALL_DIR:-}"
PIPI_NODE_DIR="${PIPI_NODE_DIR:-}"
PIPI_BIN_DIR="${PIPI_BIN_DIR:-}"
PIPI_NODE_VERSION="${PIPI_NODE_VERSION:-}"
PIPI_GITHUB_API="${PIPI_GITHUB_API:-https://api.github.com}"
PIPI_NODE_DIST_BASE="${PIPI_NODE_DIST_BASE:-}"
PIPI_RELEASE_BASE="${PIPI_RELEASE_BASE:-}"

TOTAL_STEPS=7
STEP_NUMBER=0
STEP_LABEL=""
SPINNER_PID=""
TMP_DIR=""
PIPI_ARCH=""
PIPI_TAG=""
ARCHIVE_NAME=""
PIPI_HOME=""
PIPI_NODE_HOME=""
PIPI_MANAGED_NODE_BIN=""
PREVIOUS_VERSION=""
ALREADY_INSTALLED=0
PATH_UPDATED_PROFILE=""
ON_PATH=0

if [ -t 1 ] && [ "${TERM:-dumb}" != "dumb" ]; then
	INTERACTIVE=1
	BOLD="$(printf '\033[1m')"
	DIM="$(printf '\033[2m')"
	RED="$(printf '\033[31m')"
	GREEN="$(printf '\033[32m')"
	CYAN="$(printf '\033[36m')"
	RESET="$(printf '\033[0m')"
else
	INTERACTIVE=0
	BOLD=""
	DIM=""
	RED=""
	GREEN=""
	CYAN=""
	RESET=""
fi

print_logo() {
	printf '%s' "$CYAN"
	cat <<'LOGO'

  ██████╗ ██╗██████╗ ██╗
  ██╔══██╗██║██╔══██╗██║
  ██████╔╝██║██████╔╝██║
  ██╔═══╝ ██║██╔═══╝ ██║
  ██║     ██║██║     ██║
  ╚═╝     ╚═╝╚═╝     ╚═╝

LOGO
	printf '%s' "$RESET"
	printf '%s\n\n' "${BOLD}pipi installer${RESET}${DIM} - terminal coding agent for Linux${RESET}"
}

print_help() {
	cat <<EOF
Usage: install.sh [version] [options]

Install pipi from GitHub Releases on Linux. When Node.js >= 22.19.0 is not
available, a standalone Node.js runtime is downloaded into the user data
directory and used by the pipi launcher.

Arguments:
  version                  Install a specific version (for example 0.1.0 or v0.1.0)
                           Defaults to the latest GitHub Release.

Options:
  -f, --force              Reinstall or replace an existing unmanaged pipi command
  -h, --help               Show this help

Environment:
  PIPI_VERSION             Same as the version argument
  PIPI_INSTALL_DIR         pipi install directory (default: \${XDG_DATA_HOME:-\$HOME/.local/share}/pipi)
  PIPI_NODE_DIR            managed Node.js directory (default: \${XDG_DATA_HOME:-\$HOME/.local/share}/pipi-node)
  PIPI_BIN_DIR             directory for the pipi launcher (default: first user bin directory on PATH, else ~/.local/bin)
  PIPI_NODE_VERSION        Node.js version to install when needed (default: latest Node.js 22.x)
  PIPI_NODE_DIST_BASE      override the Node.js distribution base URL
  PIPI_RELEASE_BASE        override the GitHub Release asset base URL
  PIPI_GITHUB_REPO         GitHub repository (default: Rook1eChan/pipi)
  PIPI_GITHUB_API          GitHub API base URL (default: https://api.github.com)
  PIPI_FORCE=1             Same as --force
EOF
}

error() {
	stop_spinner
	if [ "$INTERACTIVE" = 1 ]; then
		printf '\r\033[K' >&2
	fi
	printf '%sError:%s %s\n' "$RED" "$RESET" "$*" >&2
	exit 1
}

warn() {
	stop_spinner
	if [ "$INTERACTIVE" = 1 ]; then
		printf '\r\033[K' >&2
	fi
	printf '%sWarning:%s %s\n' "$RED" "$RESET" "$*" >&2
}

info() {
	if [ "$INTERACTIVE" = 1 ]; then
		printf '\r\033[K' >&2
	fi
	printf '%s\n' "$*"
}

stop_spinner() {
	if [ -n "${SPINNER_PID:-}" ]; then
		kill "$SPINNER_PID" 2>/dev/null || true
		wait "$SPINNER_PID" 2>/dev/null || true
		SPINNER_PID=""
	fi
}

cleanup() {
	stop_spinner
	if [ -n "${TMP_DIR:-}" ] && [ -d "$TMP_DIR" ]; then
		rm -rf "$TMP_DIR"
	fi
}

spinner_loop() {
	while :; do
		for frame in '|' '/' '-' '\'; do
			printf '\r\033[K%s[%d/%d]%s %s %s' "$BOLD" "$STEP_NUMBER" "$TOTAL_STEPS" "$RESET" "$STEP_LABEL" "$frame"
			sleep 0.1
		done
	done
}

print_step_line() {
	printf '\r\033[K%s[%d/%d]%s %s %s' "$BOLD" "$STEP_NUMBER" "$TOTAL_STEPS" "$RESET" "$STEP_LABEL" "$1"
}

run_step() {
	STEP_LABEL="$1"
	shift
	STEP_NUMBER=$((STEP_NUMBER + 1))
	if [ "$INTERACTIVE" = 1 ]; then
		print_step_line ""
		spinner_loop &
		SPINNER_PID=$!
		STEP_STATUS=0
		if "$@"; then
			STEP_STATUS=0
		else
			STEP_STATUS=$?
		fi
		stop_spinner
		print_step_line ""
		if [ "$STEP_STATUS" -eq 0 ]; then
			printf '%sok%s\n' "$GREEN" "$RESET"
		else
			printf '%sfailed%s\n' "$RED" "$RESET"
		fi
		return "$STEP_STATUS"
	else
		printf '[%d/%d] %s\n' "$STEP_NUMBER" "$TOTAL_STEPS" "$STEP_LABEL"
		"$@"
	fi
}

absolutize_path() {
	case "$1" in
		/*) printf '%s' "$1" ;;
		*) printf '%s/%s' "$PWD" "$1" ;;
	esac
}

sha256_file() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{ print $1 }'
	elif command -v shasum >/dev/null 2>&1; then
		shasum -a 256 "$1" | awk '{ print $1 }'
	else
		error "sha256sum or shasum is required"
	fi
}

verify_sha256_against_sums() {
	verify_file="$1"
	verify_sums="$2"
	verify_name="$3"
	verify_expected=$(awk -v file="$verify_name" '$2 == file { print $1; exit }' "$verify_sums")
	if [ -z "$verify_expected" ]; then
		error "Checksum list $verify_sums does not contain $verify_name"
	fi
	verify_actual=$(sha256_file "$verify_file")
	if [ "$verify_expected" != "$verify_actual" ]; then
		error "SHA256 checksum mismatch for $verify_name"
	fi
}

path_is_writable_or_creatable() {
	path_check="$1"
	while [ ! -e "$path_check" ]; do
		path_parent=$(dirname "$path_check")
		if [ "$path_parent" = "$path_check" ]; then
			break
		fi
		path_check="$path_parent"
	done
	[ -d "$path_check" ] && [ -w "$path_check" ]
}

is_our_launcher() {
	launcher_check="$1"
	[ -n "$launcher_check" ] || return 1
	launcher_hops=0
	while [ -L "$launcher_check" ] && [ "$launcher_hops" -lt 20 ]; do
		launcher_link=$(readlink "$launcher_check" 2>/dev/null) || return 1
		case "$launcher_link" in
			/*) launcher_check="$launcher_link" ;;
			*) launcher_check="$(dirname "$launcher_check")/$launcher_link" ;;
		esac
		launcher_hops=$((launcher_hops + 1))
	done
	[ "$launcher_check" = "$PIPI_HOME/bin/pipi" ]
}

detect_platform() {
	platform_os=$(uname -s)
	if [ "$platform_os" != "Linux" ]; then
		error "pipi only supports Linux (found $platform_os)"
	fi
	case "$(uname -m)" in
		x86_64|amd64) PIPI_ARCH="x64" ;;
		aarch64|arm64) PIPI_ARCH="arm64" ;;
		*) error "Unsupported Linux CPU architecture: $(uname -m)" ;;
	esac
}

check_required_commands() {
	command -v curl >/dev/null 2>&1 || error "curl is required"
	command -v tar >/dev/null 2>&1 || error "tar is required"
	command -v gzip >/dev/null 2>&1 || error "gzip is required"
	command -v mktemp >/dev/null 2>&1 || error "mktemp is required"
	command -v readlink >/dev/null 2>&1 || error "readlink is required"
	command -v awk >/dev/null 2>&1 || error "awk is required"
	command -v sed >/dev/null 2>&1 || error "sed is required"
	if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
		error "sha256sum or shasum is required"
	fi
}

resolve_release_version() {
	release_raw="$PIPI_VERSION"
	if [ -z "$release_raw" ]; then
		release_json=$(curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
			-H "Accept: application/vnd.github+json" \
			-H "User-Agent: pipi-install.sh" \
			"$PIPI_GITHUB_API/repos/$PIPI_GITHUB_REPO/releases/latest") || error "Could not fetch the latest pipi release from GitHub"
		release_raw=$(printf '%s\n' "$release_json" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
		if [ -z "$release_raw" ]; then
			error "Could not determine the latest pipi release tag"
		fi
	fi
	PIPI_VERSION="${release_raw#v}"
	if ! printf '%s' "$PIPI_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$'; then
		error "Invalid pipi version: $release_raw"
	fi
	PIPI_TAG="v$PIPI_VERSION"
	if [ -z "$PIPI_RELEASE_BASE" ]; then
		PIPI_RELEASE_BASE="https://github.com/$PIPI_GITHUB_REPO/releases/download/$PIPI_TAG"
	fi
	ARCHIVE_NAME="pipi-$PIPI_VERSION.tar.gz"
}

check_existing_install() {
	existing_path=$(command -v pipi 2>/dev/null || true)
	if [ -n "$existing_path" ] && ! is_our_launcher "$existing_path"; then
		if [ "$PIPI_FORCE" != "1" ]; then
			error "Found an existing pipi at $existing_path that was not installed by this installer. Remove it or rerun with --force"
		fi
		PREVIOUS_VERSION=""
		return 0
	fi
	if [ -f "$PIPI_HOME/current-version" ]; then
		PREVIOUS_VERSION=$(head -n 1 "$PIPI_HOME/current-version" 2>/dev/null || true)
	fi
	if [ "$PREVIOUS_VERSION" = "$PIPI_VERSION" ] && [ "$PIPI_FORCE" != "1" ] && [ -x "$PIPI_HOME/bin/pipi" ]; then
		ALREADY_INSTALLED=1
	fi
}

node_version_is_supported() {
	node_raw="${1#v}"
	node_major="${node_raw%%.*}"
	node_rest="${node_raw#*.}"
	if [ "$node_rest" = "$node_raw" ]; then
		return 1
	fi
	node_minor="${node_rest%%.*}"
	node_patch="${node_rest#*.}"
	node_patch="${node_patch%%[!0-9]*}"
	case "$node_major$node_minor$node_patch" in
		""|*[!0-9]*) return 1 ;;
	esac
	if [ "$node_major" -gt 22 ]; then
		return 0
	fi
	if [ "$node_major" -lt 22 ]; then
		return 1
	fi
	if [ "$node_minor" -gt 19 ]; then
		return 0
	fi
	if [ "$node_minor" -lt 19 ]; then
		return 1
	fi
	return 0
}

install_node_standalone() {
	if [ -n "$PIPI_NODE_VERSION" ]; then
		node_target="${PIPI_NODE_VERSION#v}"
		if ! printf '%s' "$node_target" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
			error "Invalid PIPI_NODE_VERSION: $PIPI_NODE_VERSION"
		fi
		node_dist_base="https://nodejs.org/dist/v$node_target"
	else
		node_dist_base="https://nodejs.org/dist/latest-v22.x"
	fi
	if [ -n "$PIPI_NODE_DIST_BASE" ]; then
		node_dist_base="$PIPI_NODE_DIST_BASE"
	fi

	node_tmp="$TMP_DIR/node"
	mkdir -p "$node_tmp" "$PIPI_NODE_HOME"
	curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
		"$node_dist_base/SHASUMS256.txt" -o "$node_tmp/SHASUMS256.txt" || error "Failed to download Node.js checksums"
	node_file=$(awk -v suffix="-linux-$PIPI_ARCH.tar.gz" '
		index($2, "node-v") == 1 &&
		length($2) >= length(suffix) &&
		substr($2, length($2) - length(suffix) + 1) == suffix { print $2; exit }
	' "$node_tmp/SHASUMS256.txt")
	if [ -z "$node_file" ]; then
		error "No Node.js Linux $PIPI_ARCH archive found at $node_dist_base"
	fi
	curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
		"$node_dist_base/$node_file" -o "$node_tmp/$node_file" || error "Failed to download Node.js archive"
	verify_sha256_against_sums "$node_tmp/$node_file" "$node_tmp/SHASUMS256.txt" "$node_file"
	node_extract_name="${node_file%.tar.gz}"
	node_dir="$PIPI_NODE_HOME/$node_extract_name"
	rm -rf "$node_dir"
	tar -xzf "$node_tmp/$node_file" -C "$PIPI_NODE_HOME" || error "Failed to extract Node.js archive"
	if [ ! -x "$node_dir/bin/node" ]; then
		error "Node.js archive did not contain bin/node"
	fi
	ln -sfn "$node_dir" "$PIPI_NODE_HOME/current" || error "Failed to update Node.js current symlink"
	"$PIPI_NODE_HOME/current/bin/node" --version >/dev/null 2>&1 || error "Installed Node.js failed to run"
}

prepare_node() {
	if command -v node >/dev/null 2>&1; then
		node_found_version=$(node --version 2>/dev/null || true)
		if node_version_is_supported "$node_found_version"; then
			PIPI_MANAGED_NODE_BIN=""
			NODE_SOURCE="system"
			NODE_SOURCE_VERSION="$node_found_version"
			return 0
		fi
	fi
	install_node_standalone
	PIPI_MANAGED_NODE_BIN="$PIPI_NODE_HOME/current/bin"
	PATH="$PIPI_MANAGED_NODE_BIN:$PATH"
	export PATH
	NODE_SOURCE="standalone"
	NODE_SOURCE_VERSION=$("$PIPI_MANAGED_NODE_BIN/node" --version)
}

download_release() {
	release_tmp="$TMP_DIR/release"
	mkdir -p "$release_tmp"
	curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
		"$PIPI_RELEASE_BASE/$ARCHIVE_NAME" -o "$release_tmp/$ARCHIVE_NAME" || error "Failed to download $ARCHIVE_NAME"
	curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
		"$PIPI_RELEASE_BASE/SHA256SUMS" -o "$release_tmp/SHA256SUMS" || error "Failed to download SHA256SUMS"
}

verify_release() {
	verify_sha256_against_sums \
		"$TMP_DIR/release/$ARCHIVE_NAME" \
		"$TMP_DIR/release/SHA256SUMS" \
		"$ARCHIVE_NAME"
}

install_release() {
	mkdir -p "$PIPI_HOME/releases" "$PIPI_HOME/bin"
	install_staging="$PIPI_HOME/.staging.$$"
	rm -rf "$install_staging"
	mkdir -p "$install_staging"
	if ! tar -xzf "$TMP_DIR/release/$ARCHIVE_NAME" -C "$install_staging"; then
		rm -rf "$install_staging"
		error "Failed to extract $ARCHIVE_NAME"
	fi
	install_extracted="$install_staging/pipi-$PIPI_VERSION"
	if [ ! -x "$install_extracted/bin/pipi" ]; then
		rm -rf "$install_staging"
		error "Release archive is missing bin/pipi"
	fi
	install_target="$PIPI_HOME/releases/$PIPI_VERSION"
	rm -rf "$install_target"
	if ! mv "$install_extracted" "$install_target"; then
		rm -rf "$install_staging"
		error "Failed to move release into $install_target"
	fi
	rm -rf "$install_staging"
	ln -sfn "releases/$PIPI_VERSION" "$PIPI_HOME/current" || error "Failed to update pipi current symlink"
	printf '%s\n' "$PIPI_VERSION" >"$PIPI_HOME/current-version"
	if [ -n "$PIPI_MANAGED_NODE_BIN" ]; then
		printf '%s\n' "$PIPI_MANAGED_NODE_BIN" >"$PIPI_HOME/node-bin-path"
	else
		rm -f "$PIPI_HOME/node-bin-path"
	fi

	launcher_tmp="$PIPI_HOME/bin/pipi.tmp.$$"
	cat >"$launcher_tmp" <<'LAUNCHER'
#!/bin/sh
set -eu
self=$0
while [ -L "$self" ]; do
	link=$(readlink "$self")
	case $link in
		/*) self=$link ;;
		*) self=$(dirname "$self")/$link ;;
	esac
done
bin_dir=$(CDPATH= cd -- "$(dirname -- "$self")" && pwd)
install_root=$(CDPATH= cd -- "$bin_dir/.." && pwd)
if [ -f "$install_root/node-bin-path" ]; then
	IFS= read -r managed_node_bin < "$install_root/node-bin-path" || managed_node_bin=
	if [ -n "$managed_node_bin" ] && [ -x "$managed_node_bin/node" ]; then
		PATH="$managed_node_bin:$PATH"
		export PATH
	fi
fi
exec "$install_root/current/bin/pipi" "$@"
LAUNCHER
	chmod 755 "$launcher_tmp"
	mv -f "$launcher_tmp" "$PIPI_HOME/bin/pipi"

	smoke_home="$TMP_DIR/smoke-home"
	mkdir -p "$smoke_home"
	smoke_output=$(HOME="$smoke_home" \
		XDG_CONFIG_HOME="$smoke_home/.config" \
		XDG_CACHE_HOME="$smoke_home/.cache" \
		PIPI_CODING_AGENT_DIR="$smoke_home/.pipi/agent" \
		PIPI_OFFLINE="1" \
		"$PIPI_HOME/bin/pipi" --version 2>&1) || error "Installed pipi failed its smoke test: $smoke_output"
	if [ "$smoke_output" != "$PIPI_VERSION" ]; then
		error "Installed pipi reported version '$smoke_output'; expected '$PIPI_VERSION'"
	fi
}

bin_entry_is_usable() {
	entry_path="$1"
	if [ ! -e "$entry_path" ] && [ ! -L "$entry_path" ]; then
		return 0
	fi
	if is_our_launcher "$entry_path"; then
		return 0
	fi
	[ "$PIPI_FORCE" = "1" ]
}

select_bin_directory() {
	if [ -n "$PIPI_BIN_DIR" ]; then
		PIPI_BIN_DIR=$(absolutize_path "$PIPI_BIN_DIR")
		return 0
	fi
	for candidate_dir in "$HOME/.local/bin" "$HOME/bin" "$HOME/.bin" "$HOME/local/bin"; do
		case ":${PATH:-}:" in
			*":$candidate_dir:"*)
				if path_is_writable_or_creatable "$candidate_dir" && bin_entry_is_usable "$candidate_dir/pipi"; then
					PIPI_BIN_DIR="$candidate_dir"
					return 0
				fi
				;;
		esac
	done
	PIPI_BIN_DIR="$HOME/.local/bin"
}

install_launcher() {
	mkdir -p "$PIPI_BIN_DIR"
	launcher_link_path="$PIPI_BIN_DIR/pipi"
	if [ -e "$launcher_link_path" ] || [ -L "$launcher_link_path" ]; then
		if ! is_our_launcher "$launcher_link_path"; then
			if [ "$PIPI_FORCE" = "1" ]; then
				rm -f "$launcher_link_path"
			else
				error "Refusing to replace existing command at $launcher_link_path (use --force to overwrite)"
			fi
		fi
	fi
	ln -sfn "$PIPI_HOME/bin/pipi" "$launcher_link_path" || error "Failed to create launcher at $launcher_link_path"
}

detect_profile_file() {
	shell_name=$(basename "${SHELL:-sh}")
	case "$shell_name" in
		zsh) printf '%s/.zshrc' "$HOME" ;;
		bash)
			if [ -f "$HOME/.bashrc" ]; then
				printf '%s/.bashrc' "$HOME"
			else
				printf '%s/.profile' "$HOME"
			fi
			;;
		fish) printf '%s/.config/fish/config.fish' "$HOME" ;;
		*) printf '%s/.profile' "$HOME" ;;
	esac
}

configure_path() {
	case ":${PATH:-}:" in
		*":$PIPI_BIN_DIR:"*) ON_PATH=1 ;;
		*) ON_PATH=0 ;;
	esac
	if [ "$ON_PATH" = "1" ]; then
		return 0
	fi
	profile_file=$(detect_profile_file)
	if [ -z "$profile_file" ] || [ -z "${HOME:-}" ]; then
		return 0
	fi
	profile_dir=$(dirname "$profile_file")
	if [ "$profile_dir" != "." ]; then
		mkdir -p "$profile_dir" 2>/dev/null || true
	fi
	marker_start="# >>> pipi installer >>>"
	marker_end="# <<< pipi installer <<<"
	if [ -f "$profile_file" ] && grep -Fq "$marker_start" "$profile_file" 2>/dev/null; then
		PATH_UPDATED_PROFILE="$profile_file"
		return 0
	fi
	profile_tmp="$profile_file.pipi.$$"
	if [ -f "$profile_file" ]; then
		cat "$profile_file" >"$profile_tmp" 2>/dev/null || true
	else
		: >"$profile_tmp" 2>/dev/null || true
	fi
	if {
		printf '\n%s\n' "$marker_start"
		if [ "$profile_file" = "$HOME/.config/fish/config.fish" ]; then
			printf 'fish_add_path "%s"\n' "$PIPI_BIN_DIR"
		else
			printf 'export PATH="%s:$PATH"\n' "$PIPI_BIN_DIR"
		fi
		printf '%s\n' "$marker_end"
	} >>"$profile_tmp" 2>/dev/null; then
		if mv -f "$profile_tmp" "$profile_file" 2>/dev/null; then
			PATH_UPDATED_PROFILE="$profile_file"
			return 0
		fi
	fi
	rm -f "$profile_tmp" 2>/dev/null || true
}

finish_install() {
	select_bin_directory
	install_launcher
	configure_path
}

parse_args() {
	while [ $# -gt 0 ]; do
		case "$1" in
			-f|--force)
				PIPI_FORCE=1
				;;
			-h|--help)
				print_help
				exit 0
				;;
			-*)
				error "Unknown option: $1"
				;;
			*)
				if [ -n "$PIPI_VERSION" ]; then
					error "Multiple versions specified"
				fi
				PIPI_VERSION="$1"
				;;
		esac
		shift
	done
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

parse_args "$@"
print_logo
detect_platform
check_required_commands

if [ -z "$PIPI_INSTALL_DIR" ]; then
	PIPI_INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/pipi"
fi
if [ -z "$PIPI_NODE_DIR" ]; then
	PIPI_NODE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/pipi-node"
fi
PIPI_HOME=$(absolutize_path "$PIPI_INSTALL_DIR")
PIPI_NODE_HOME=$(absolutize_path "$PIPI_NODE_DIR")
TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/pipi-install.XXXXXX")
if [ -n "$PIPI_BIN_DIR" ]; then
	PIPI_BIN_DIR=$(absolutize_path "$PIPI_BIN_DIR")
fi

run_step "Resolve pipi release" resolve_release_version
printf '  Target: pipi %s (linux-%s)\n' "$PIPI_VERSION" "$PIPI_ARCH"

run_step "Check existing installation" check_existing_install
if [ "$ALREADY_INSTALLED" = "1" ]; then
	printf '\npipi %s is already installed at %s\n' "$PIPI_VERSION" "$PIPI_HOME"
	if [ -x "$PIPI_HOME/bin/pipi" ]; then
		printf 'Run: %s\n' "$PIPI_HOME/bin/pipi"
	fi
	printf 'Use --force to reinstall.\n'
	exit 0
fi
if [ -n "$PREVIOUS_VERSION" ] && [ "$PREVIOUS_VERSION" != "$PIPI_VERSION" ]; then
	printf '  Updating pipi %s -> %s\n' "$PREVIOUS_VERSION" "$PIPI_VERSION"
fi

run_step "Prepare Node.js runtime" prepare_node
if [ "$NODE_SOURCE" = "standalone" ]; then
	printf '  Node.js: %s (installed at %s)\n' "$NODE_SOURCE_VERSION" "$PIPI_NODE_HOME/current"
else
	printf '  Node.js: %s (system)\n' "$NODE_SOURCE_VERSION"
fi

run_step "Download release archive" download_release
run_step "Verify SHA256 checksum" verify_release
run_step "Install pipi and run smoke test" install_release
run_step "Configure launcher and PATH" finish_install

printf '\n%s%s pipi %s installed successfully!%s\n' "$GREEN" "$BOLD" "$PIPI_VERSION" "$RESET"
printf '  Install: %s\n' "$PIPI_HOME"
if [ "$ON_PATH" = "1" ]; then
	printf '  Run:     pipi\n'
else
	printf '  Run:     %s\n' "$PIPI_BIN_DIR/pipi"
	if [ -n "$PATH_UPDATED_PROFILE" ]; then
		printf '  Added %s to PATH in %s\n' "$PIPI_BIN_DIR" "$PATH_UPDATED_PROFILE"
		printf '  Reload your shell or run: . "%s"\n' "$PATH_UPDATED_PROFILE"
	else
		printf '  Add to PATH: export PATH="%s:$PATH"\n' "$PIPI_BIN_DIR"
	fi
fi
