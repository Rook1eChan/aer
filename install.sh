#!/bin/sh
set -eu

AER_GITHUB_REPO="${AER_GITHUB_REPO:-Rook1eChan/aer}"
AER_VERSION="${AER_VERSION:-}"
AER_VERSION_EXPLICIT=0
AER_FORCE="${AER_FORCE:-0}"
AER_INSTALL_DIR="${AER_INSTALL_DIR:-}"
AER_NODE_DIR="${AER_NODE_DIR:-}"
AER_BIN_DIR="${AER_BIN_DIR:-}"
AER_NODE_VERSION="${AER_NODE_VERSION:-}"
AER_GITHUB_API="${AER_GITHUB_API:-https://api.github.com}"
AER_NODE_DIST_BASE="${AER_NODE_DIST_BASE:-}"
AER_RELEASE_MIRRORS="${AER_RELEASE_MIRRORS:-}"

TOTAL_STEPS=7
STEP_NUMBER=0
STEP_LABEL=""
SPINNER_PID=""
DOWNLOAD_PID=""
DOWNLOAD_ERROR=""
TMP_DIR=""
AER_ARCH=""
AER_TAG=""
ARCHIVE_NAME=""
AER_HOME=""
AER_NODE_HOME=""
AER_MANAGED_NODE_BIN=""
PREVIOUS_VERSION=""
ALREADY_INSTALLED=0
SKIP_DOWNGRADE=0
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

   █████╗  ███████╗ ██████╗
  ██╔══██╗ ██╔════╝ ██╔══██╗
  ███████║ █████╗   ██████╔╝
  ██╔══██║ ██╔══╝   ██╔══██╗
  ██║  ██║ ███████╗ ██║  ██║
  ╚═╝  ╚═╝ ╚══════╝ ╚═╝  ╚═╝

LOGO
	printf '%s' "$RESET"
	printf '%s\n\n' "${BOLD}aer installer${RESET}${DIM} - terminal coding agent for Linux${RESET}"
}

print_help() {
	cat <<EOF
Usage: install.sh [version] [options]

Install or update aer from GitHub Releases on Linux. When Node.js >= 22.19.0 is
not available, a standalone Node.js runtime is downloaded into the user data
directory and used by the aer launcher.

If aer is already installed by this installer, rerunning install.sh checks the
latest version and downloads an update only when a newer release is available.

Arguments:
  version                  Install a specific version (for example 0.1.0 or v0.1.0)
                           Defaults to the latest GitHub Release.

Options:
  -f, --force              Reinstall or replace an existing unmanaged aer command
  -h, --help               Show this help

Environment:
  AER_VERSION             Same as the version argument
  AER_INSTALL_DIR         aer install directory (default: \${XDG_DATA_HOME:-\$HOME/.local/share}/aer)
  AER_NODE_DIR            managed Node.js directory (default: \${XDG_DATA_HOME:-\$HOME/.local/share}/aer-node)
  AER_BIN_DIR             directory for the aer launcher (default: first user bin directory on PATH, else ~/.local/bin)
  AER_NODE_VERSION        Node.js version to install when needed (default: latest Node.js 22.x)
  AER_NODE_DIST_BASE      override the Node.js distribution base URL
  AER_RELEASE_MIRRORS     space-separated mirror prefixes (default: https://gh-proxy.com)
  AER_GITHUB_REPO         GitHub repository (default: Rook1eChan/aer)
  AER_GITHUB_API          GitHub API base URL (default: https://api.github.com)
  AER_FORCE=1             Same as --force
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
	if [ -n "${DOWNLOAD_PID:-}" ]; then
		kill "$DOWNLOAD_PID" 2>/dev/null || true
		wait "$DOWNLOAD_PID" 2>/dev/null || true
		DOWNLOAD_PID=""
	fi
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

run_live_step() {
	STEP_LABEL="$1"
	shift
	STEP_NUMBER=$((STEP_NUMBER + 1))
	if [ "$INTERACTIVE" = 1 ]; then
		printf '\r\033[K%s[%d/%d]%s %s\n' "$BOLD" "$STEP_NUMBER" "$TOTAL_STEPS" "$RESET" "$STEP_LABEL"
	else
		printf '[%d/%d] %s\n' "$STEP_NUMBER" "$TOTAL_STEPS" "$STEP_LABEL"
	fi
	"$@"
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
	[ "$launcher_check" = "$AER_HOME/bin/aer" ]
}

detect_platform() {
	platform_os=$(uname -s)
	if [ "$platform_os" != "Linux" ]; then
		error "aer only supports Linux (found $platform_os)"
	fi
	case "$(uname -m)" in
		x86_64|amd64) AER_ARCH="x64" ;;
		aarch64|arm64) AER_ARCH="arm64" ;;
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
	command -v sort >/dev/null 2>&1 || error "sort is required"
	command -v od >/dev/null 2>&1 || error "od is required"
	command -v wc >/dev/null 2>&1 || error "wc is required"
	command -v date >/dev/null 2>&1 || error "date is required"
	if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
		error "sha256sum or shasum is required"
	fi
}

fetch_latest_release_from_api() {
	if [ -n "${GITHUB_TOKEN:-}" ]; then
		release_json=$(curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
			-H "Accept: application/vnd.github+json" \
			-H "User-Agent: aer-install.sh" \
			-H "Authorization: Bearer $GITHUB_TOKEN" \
			"$AER_GITHUB_API/repos/$AER_GITHUB_REPO/releases/latest") || return 1
	else
		release_json=$(curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
			-H "Accept: application/vnd.github+json" \
			-H "User-Agent: aer-install.sh" \
			"$AER_GITHUB_API/repos/$AER_GITHUB_REPO/releases/latest") || return 1
	fi
	printf '%s\n' "$release_json" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1
}

resolve_release_version() {
	release_raw="$AER_VERSION"
	if [ -z "$release_raw" ]; then
		# 优先跟随 releases/latest 的 302 重定向，避开匿名 GitHub API 限流。
		# 显式覆盖 AER_GITHUB_API 时（例如测试或镜像）先走该 API。
		if [ "$AER_GITHUB_API" != "https://api.github.com" ]; then
			release_raw=$(fetch_latest_release_from_api || true)
			if [ -z "$release_raw" ]; then
				error "Could not fetch the latest aer release from GitHub"
			fi
		else
			latest_location=$(curl -sS --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
				-H "User-Agent: aer-install.sh" \
				-o /dev/null -w '%{redirect_url}' \
				"https://github.com/$AER_GITHUB_REPO/releases/latest" 2>/dev/null || true)
			case "$latest_location" in
				*/releases/tag/*)
					release_raw="${latest_location##*/releases/tag/}"
					release_raw="${release_raw%%[/?#]*}"
					;;
			esac
			if [ -z "$release_raw" ]; then
				release_raw=$(fetch_latest_release_from_api || true)
			fi
			if [ -z "$release_raw" ]; then
				error "Could not determine the latest aer release tag"
			fi
		fi
	fi
	AER_VERSION="${release_raw#v}"
	if ! printf '%s' "$AER_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$'; then
		error "Invalid aer version: $release_raw"
	fi
	AER_TAG="v$AER_VERSION"
	ARCHIVE_NAME="aer-$AER_VERSION.tar.gz"
}

compare_versions() {
	awk -v left="${1#v}" -v right="${2#v}" 'BEGIN {
		sub(/\+.*$/, "", left)
		sub(/\+.*$/, "", right)
		left_pre = ""
		right_pre = ""
		if (index(left, "-") > 0) {
			left_pre = substr(left, index(left, "-") + 1)
			left = substr(left, 1, index(left, "-") - 1)
		}
		if (index(right, "-") > 0) {
			right_pre = substr(right, index(right, "-") + 1)
			right = substr(right, 1, index(right, "-") - 1)
		}
		split(left, l, ".")
		split(right, r, ".")
		for (i = 1; i <= 3; i++) {
			ln = l[i] + 0
			rn = r[i] + 0
			if (ln != rn) {
				print (ln > rn ? 1 : -1)
				exit
			}
		}
		if (left_pre == right_pre) print 0
		else if (left_pre == "") print 1
		else if (right_pre == "") print -1
		else print (left_pre > right_pre ? 1 : -1)
	}'
}

check_existing_install() {
	existing_path=$(command -v aer 2>/dev/null || true)
	if [ -n "$existing_path" ] && ! is_our_launcher "$existing_path"; then
		if [ "$AER_FORCE" != "1" ]; then
			error "Found an existing aer at $existing_path that was not installed by this installer. Update it with its package manager or 'aer update', or rerun with --force to replace it"
		fi
		PREVIOUS_VERSION=""
		return 0
	fi
	if [ -f "$AER_HOME/current-version" ]; then
		PREVIOUS_VERSION=$(head -n 1 "$AER_HOME/current-version" 2>/dev/null || true)
	fi
	if [ -z "$PREVIOUS_VERSION" ]; then
		return 0
	fi
	version_cmp=$(compare_versions "$AER_VERSION" "$PREVIOUS_VERSION")
	if [ "$version_cmp" -eq 0 ] && [ "$AER_FORCE" != "1" ] && [ -x "$AER_HOME/bin/aer" ]; then
		ALREADY_INSTALLED=1
	elif [ "$version_cmp" -lt 0 ] && [ "$AER_VERSION_EXPLICIT" != "1" ] && [ "$AER_FORCE" != "1" ]; then
		SKIP_DOWNGRADE=1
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
	if [ -n "$AER_NODE_VERSION" ]; then
		node_target="${AER_NODE_VERSION#v}"
		if ! printf '%s' "$node_target" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
			error "Invalid AER_NODE_VERSION: $AER_NODE_VERSION"
		fi
		node_dist_base="https://nodejs.org/dist/v$node_target"
	else
		node_dist_base="https://nodejs.org/dist/latest-v22.x"
	fi
	if [ -n "$AER_NODE_DIST_BASE" ]; then
		node_dist_base="$AER_NODE_DIST_BASE"
	fi

	node_tmp="$TMP_DIR/node"
	mkdir -p "$node_tmp" "$AER_NODE_HOME"
	curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
		"$node_dist_base/SHASUMS256.txt" -o "$node_tmp/SHASUMS256.txt" || error "Failed to download Node.js checksums"
	node_file=$(awk -v suffix="-linux-$AER_ARCH.tar.gz" '
		index($2, "node-v") == 1 &&
		length($2) >= length(suffix) &&
		substr($2, length($2) - length(suffix) + 1) == suffix { print $2; exit }
	' "$node_tmp/SHASUMS256.txt")
	if [ -z "$node_file" ]; then
		error "No Node.js Linux $AER_ARCH archive found at $node_dist_base"
	fi
	curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
		"$node_dist_base/$node_file" -o "$node_tmp/$node_file" || error "Failed to download Node.js archive"
	verify_sha256_against_sums "$node_tmp/$node_file" "$node_tmp/SHASUMS256.txt" "$node_file"
	node_extract_name="${node_file%.tar.gz}"
	node_dir="$AER_NODE_HOME/$node_extract_name"
	rm -rf "$node_dir"
	tar -xzf "$node_tmp/$node_file" -C "$AER_NODE_HOME" || error "Failed to extract Node.js archive"
	if [ ! -x "$node_dir/bin/node" ]; then
		error "Node.js archive did not contain bin/node"
	fi
	ln -sfn "$node_dir" "$AER_NODE_HOME/current" || error "Failed to update Node.js current symlink"
	"$AER_NODE_HOME/current/bin/node" --version >/dev/null 2>&1 || error "Installed Node.js failed to run"
}

prepare_node() {
	if command -v node >/dev/null 2>&1; then
		node_found_version=$(node --version 2>/dev/null || true)
		if node_version_is_supported "$node_found_version"; then
			AER_MANAGED_NODE_BIN=""
			NODE_SOURCE="system"
			NODE_SOURCE_VERSION="$node_found_version"
			return 0
		fi
	fi
	install_node_standalone
	AER_MANAGED_NODE_BIN="$AER_NODE_HOME/current/bin"
	PATH="$AER_MANAGED_NODE_BIN:$PATH"
	export PATH
	NODE_SOURCE="standalone"
	NODE_SOURCE_VERSION=$("$AER_MANAGED_NODE_BIN/node" --version)
}

format_bytes() {
	awk -v bytes="${1:-0}" 'BEGIN {
		bytes = bytes + 0
		if (bytes < 0) bytes = 0
		if (bytes >= 1073741824) printf "%.2f GB", bytes / 1073741824
		else if (bytes >= 1048576) printf "%.1f MB", bytes / 1048576
		else if (bytes >= 1024) printf "%.1f KB", bytes / 1024
		else printf "%.0f B", bytes
	}'
}

now_ms() {
	now_value=$(date +%s%3N 2>/dev/null || true)
	case "$now_value" in
		''|*[!0-9]*)
			now_value=$(date +%s)
			now_value=$((now_value * 1000))
			;;
	esac
	printf '%s' "$now_value"
}

file_size() {
	if [ -f "$1" ]; then
		wc -c <"$1" | tr -d ' '
	else
		printf '0'
	fi
}

probe_release_candidate() {
	probe_index="$1"
	probe_url="$2"
	probe_body="$TMP_DIR/release/probe-$probe_index.body"
	probe_result="$TMP_DIR/release/probe-$probe_index.result"
	probe_meta=$(curl -sS -L --connect-timeout 5 --max-time 6 --range 0-524287 \
		-H "User-Agent: aer-install.sh" \
		-o "$probe_body" -w '%{http_code} %{speed_download}' "$probe_url" 2>/dev/null || true)
	probe_code=$(printf '%s\n' "$probe_meta" | awk 'NR == 1 { print $1 }')
	probe_speed=$(printf '%s\n' "$probe_meta" | awk 'NR == 1 { print $2 }')
	probe_magic=$(od -An -tx1 -N2 "$probe_body" 2>/dev/null | tr -d ' \n')
	if { [ "$probe_code" = "200" ] || [ "$probe_code" = "206" ]; } && [ "$probe_magic" = "1f8b" ]; then
		awk -v speed="${probe_speed:-0}" 'BEGIN {
			if (speed + 0 > 0) printf "%.0f\n", speed + 0
			else print 0
		}' >"$probe_result"
	else
		printf '0\n' >"$probe_result"
	fi
	rm -f "$probe_body"
}

download_with_progress() {
	dl_url="$1"
	dl_output="$2"
	dl_label="$3"
	DOWNLOAD_ERROR=""
	dl_total=$(curl -sS -I -L --connect-timeout 15 --max-time 20 \
		-H "User-Agent: aer-install.sh" "$dl_url" 2>/dev/null \
		| tr -d '\r' \
		| awk 'BEGIN { IGNORECASE = 1 } /^content-length:[[:space:]]*[0-9]+/ { size = $2 } END { if (size != "") print size + 0 }')
	case "$dl_total" in
		''|*[!0-9]*) dl_total=0 ;;
	esac
	dl_error="$TMP_DIR/download.err"
	dl_temp="${dl_output}.part.$$"
	rm -f "$dl_temp" "$dl_error"
	if [ "$INTERACTIVE" != 1 ]; then
		printf '  Downloading %s...\n' "$dl_label"
	fi
	curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
		-H "User-Agent: aer-install.sh" "$dl_url" -o "$dl_temp" 2>"$dl_error" &
	DOWNLOAD_PID=$!
	dl_start=$(now_ms)
	dl_last_time=$dl_start
	dl_last_size=0
	dl_rate=0
	while kill -0 "$DOWNLOAD_PID" 2>/dev/null; do
		dl_size=$(file_size "$dl_temp")
		dl_now=$(now_ms)
		dl_elapsed=$((dl_now - dl_last_time))
		if [ "$dl_elapsed" -ge 200 ]; then
			dl_delta=$((dl_size - dl_last_size))
			dl_rate=$(awk -v bytes="$dl_delta" -v ms="$dl_elapsed" 'BEGIN {
				if (bytes < 0) bytes = 0
				if (ms > 0) printf "%.0f", bytes * 1000 / ms
				else print 0
			}')
			dl_last_size=$dl_size
			dl_last_time=$dl_now
		fi
		if [ "$INTERACTIVE" = 1 ]; then
			if [ "$dl_total" -gt 0 ]; then
				printf '\r\033[K  %s  %s / %s  %s/s' "$dl_label" "$(format_bytes "$dl_size")" "$(format_bytes "$dl_total")" "$(format_bytes "$dl_rate")"
			else
				printf '\r\033[K  %s  %s  %s/s' "$dl_label" "$(format_bytes "$dl_size")" "$(format_bytes "$dl_rate")"
			fi
		fi
		sleep 0.2
	done
	dl_status=0
	if wait "$DOWNLOAD_PID"; then
		dl_status=0
	else
		dl_status=$?
	fi
	DOWNLOAD_PID=""
	dl_size=$(file_size "$dl_temp")
	if [ "$dl_status" -ne 0 ] || [ "$dl_size" -le 0 ]; then
		if [ -s "$dl_error" ]; then
			DOWNLOAD_ERROR=$(awk 'NF { line = $0 } END { print line }' "$dl_error")
		else
			DOWNLOAD_ERROR="exit code $dl_status"
		fi
		if [ "$INTERACTIVE" = 1 ]; then
			printf '\n'
		fi
		rm -f "$dl_temp"
		return 1
	fi
	dl_now=$(now_ms)
	dl_elapsed=$((dl_now - dl_start))
	dl_avg=$(awk -v bytes="$dl_size" -v ms="$dl_elapsed" 'BEGIN {
		if (ms > 0) printf "%.0f", bytes * 1000 / ms
		else print 0
	}')
	if [ "$INTERACTIVE" = 1 ]; then
		if [ "$dl_total" -gt 0 ]; then
			printf '\r\033[K  %s  %s / %s  %s/s\n' "$dl_label" "$(format_bytes "$dl_size")" "$(format_bytes "$dl_total")" "$(format_bytes "$dl_avg")"
		else
			printf '\r\033[K  %s  %s  %s/s\n' "$dl_label" "$(format_bytes "$dl_size")" "$(format_bytes "$dl_avg")"
		fi
	else
		printf '  Downloaded %s (%s, avg %s/s)\n' "$dl_label" "$(format_bytes "$dl_size")" "$(format_bytes "$dl_avg")"
	fi
	mv -f "$dl_temp" "$dl_output"
}

download_release() {
	release_tmp="$TMP_DIR/release"
	mkdir -p "$release_tmp"
	origin_base="https://github.com/$AER_GITHUB_REPO/releases/download/$AER_TAG"
	candidate_file="$release_tmp/candidates"
	printf 'GitHub origin|%s\n' "$origin_base" >"$candidate_file"
	mirrors="${AER_RELEASE_MIRRORS:-https://gh-proxy.com}"
	for mirror_prefix in $mirrors; do
		mirror_prefix="${mirror_prefix%/}"
		[ -n "$mirror_prefix" ] || continue
		mirror_label="${mirror_prefix#*://}"
		printf '%s|%s/%s\n' "$mirror_label" "$mirror_prefix" "$origin_base" >>"$candidate_file"
	done

	if [ "$INTERACTIVE" = 1 ]; then
		printf '  Testing download sources...\n'
	fi
	candidate_index=0
	while IFS='|' read -r candidate_label candidate_base; do
		[ -n "$candidate_label" ] || continue
		candidate_index=$((candidate_index + 1))
		probe_release_candidate "$candidate_index" "$candidate_base/$ARCHIVE_NAME" &
	done <"$candidate_file"
	wait

	ranked_file="$release_tmp/ranked"
	: >"$ranked_file"
	candidate_index=0
	while IFS='|' read -r candidate_label candidate_base; do
		[ -n "$candidate_label" ] || continue
		candidate_index=$((candidate_index + 1))
		candidate_speed=$(awk 'NR == 1 { print $1 + 0 }' "$release_tmp/probe-$candidate_index.result" 2>/dev/null || true)
		case "$candidate_speed" in
			''|*[!0-9]*) candidate_speed=0 ;;
		esac
		printf '%s|%s|%s|%s\n' "$candidate_speed" "$candidate_index" "$candidate_label" "$candidate_base" >>"$ranked_file"
		if [ "$INTERACTIVE" = 1 ]; then
			if [ "$candidate_speed" -gt 0 ]; then
				printf '    %-24s %s/s\n' "$candidate_label" "$(format_bytes "$candidate_speed")"
			else
				printf '    %-24s unavailable\n' "$candidate_label"
			fi
		fi
	done <"$candidate_file"
	sort_file="$release_tmp/ranked.sorted"
	sort -t '|' -k1,1nr -k2,2n "$ranked_file" >"$sort_file"
	selected_label=$(awk -F '|' 'NR == 1 { print $3 }' "$sort_file")
	if [ "$INTERACTIVE" = 1 ]; then
		printf '  Selected source: %s\n' "$selected_label"
	else
		printf '  Download source: %s\n' "$selected_label"
	fi

	while IFS='|' read -r candidate_speed candidate_index candidate_label candidate_base; do
		[ -n "$candidate_label" ] || continue
		if download_with_progress "$candidate_base/$ARCHIVE_NAME" "$release_tmp/$ARCHIVE_NAME" "$ARCHIVE_NAME"; then
			if curl -fsSL --connect-timeout 15 --retry 5 --retry-delay 2 --retry-all-errors \
				-H "User-Agent: aer-install.sh" \
				"$candidate_base/SHA256SUMS" -o "$release_tmp/SHA256SUMS" 2>/dev/null; then
				return 0
			fi
			DOWNLOAD_ERROR="failed to download SHA256SUMS"
			rm -f "$release_tmp/$ARCHIVE_NAME"
		fi
		warn "Download from $candidate_label failed${DOWNLOAD_ERROR:+: $DOWNLOAD_ERROR}; trying next source"
	done <"$sort_file"
	error "Failed to download $ARCHIVE_NAME from all release sources"
}

verify_release() {
	verify_sha256_against_sums \
		"$TMP_DIR/release/$ARCHIVE_NAME" \
		"$TMP_DIR/release/SHA256SUMS" \
		"$ARCHIVE_NAME"
}

cleanup_old_releases() {
	[ -d "$AER_HOME/releases" ] || return 0
	for release_dir in "$AER_HOME/releases"/*; do
		[ -d "$release_dir" ] || continue
		release_name=${release_dir##*/}
		case "$release_name" in
			"$AER_VERSION"|"$PREVIOUS_VERSION") continue ;;
		esac
		if printf '%s' "$release_name" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$'; then
			rm -rf "$release_dir" 2>/dev/null || true
		fi
	done
}

install_release() {
	mkdir -p "$AER_HOME/releases" "$AER_HOME/bin"
	install_staging="$AER_HOME/.staging.$$"
	rm -rf "$install_staging"
	mkdir -p "$install_staging"
	if ! tar -xzf "$TMP_DIR/release/$ARCHIVE_NAME" -C "$install_staging"; then
		rm -rf "$install_staging"
		error "Failed to extract $ARCHIVE_NAME"
	fi
	install_extracted="$install_staging/aer-$AER_VERSION"
	if [ ! -x "$install_extracted/bin/aer" ]; then
		rm -rf "$install_staging"
		error "Release archive is missing bin/aer"
	fi

	smoke_home="$TMP_DIR/smoke-home"
	rm -rf "$smoke_home"
	mkdir -p "$smoke_home"
	smoke_failed=0
	smoke_output=$(HOME="$smoke_home" \
		XDG_CONFIG_HOME="$smoke_home/.config" \
		XDG_CACHE_HOME="$smoke_home/.cache" \
		AER_CODING_AGENT_DIR="$smoke_home/.aer/agent" \
		AER_OFFLINE="1" \
		"$install_extracted/bin/aer" --version 2>&1) || smoke_failed=1
	if [ "$smoke_failed" = "1" ]; then
		rm -rf "$install_staging"
		error "Staged aer failed its smoke test: $smoke_output"
	fi
	if [ "$smoke_output" != "$AER_VERSION" ]; then
		rm -rf "$install_staging"
		error "Staged aer reported version '$smoke_output'; expected '$AER_VERSION'"
	fi

	install_target="$AER_HOME/releases/$AER_VERSION"
	install_backup=""
	if [ -e "$install_target" ]; then
		install_backup="$install_staging/previous-release"
		if ! mv "$install_target" "$install_backup"; then
			rm -rf "$install_staging"
			error "Failed to prepare existing release directory $install_target"
		fi
	fi
	if ! mv "$install_extracted" "$install_target"; then
		if [ -n "$install_backup" ] && [ -e "$install_backup" ]; then
			mv "$install_backup" "$install_target" 2>/dev/null || true
		fi
		rm -rf "$install_staging"
		error "Failed to move release into $install_target"
	fi
	rm -rf "$install_staging"

	ln -sfn "releases/$AER_VERSION" "$AER_HOME/current" || error "Failed to update aer current symlink"
	version_tmp="$AER_HOME/current-version.tmp.$$"
	printf '%s\n' "$AER_VERSION" >"$version_tmp"
	mv -f "$version_tmp" "$AER_HOME/current-version" || error "Failed to update aer version file"
	if [ -n "$AER_MANAGED_NODE_BIN" ]; then
		printf '%s\n' "$AER_MANAGED_NODE_BIN" >"$AER_HOME/node-bin-path"
	else
		rm -f "$AER_HOME/node-bin-path"
	fi

	launcher_tmp="$AER_HOME/bin/aer.tmp.$$"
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
AER_INSTALL_ROOT=$install_root
export AER_INSTALL_ROOT
if [ -f "$install_root/node-bin-path" ]; then
	IFS= read -r managed_node_bin < "$install_root/node-bin-path" || managed_node_bin=
	if [ -n "$managed_node_bin" ] && [ -x "$managed_node_bin/node" ]; then
		PATH="$managed_node_bin:$PATH"
		export PATH
	fi
fi
exec "$install_root/current/bin/aer" "$@"
LAUNCHER
	chmod 755 "$launcher_tmp"
	mv -f "$launcher_tmp" "$AER_HOME/bin/aer"

	smoke_failed=0
	smoke_output=$(HOME="$smoke_home" \
		XDG_CONFIG_HOME="$smoke_home/.config" \
		XDG_CACHE_HOME="$smoke_home/.cache" \
		AER_CODING_AGENT_DIR="$smoke_home/.aer/agent" \
		AER_OFFLINE="1" \
		"$AER_HOME/bin/aer" --version 2>&1) || smoke_failed=1
	if [ "$smoke_failed" = "1" ] || [ "$smoke_output" != "$AER_VERSION" ]; then
		if [ -n "$PREVIOUS_VERSION" ] && [ "$PREVIOUS_VERSION" != "$AER_VERSION" ] && [ -d "$AER_HOME/releases/$PREVIOUS_VERSION" ]; then
			ln -sfn "releases/$PREVIOUS_VERSION" "$AER_HOME/current" 2>/dev/null || true
			printf '%s\n' "$PREVIOUS_VERSION" >"$AER_HOME/current-version" 2>/dev/null || true
		fi
		if [ "$smoke_failed" = "1" ]; then
			error "Installed aer failed its smoke test: $smoke_output"
		fi
		error "Installed aer reported version '$smoke_output'; expected '$AER_VERSION'"
	fi

	cleanup_old_releases
}

bin_entry_is_usable() {
	entry_path="$1"
	if [ ! -e "$entry_path" ] && [ ! -L "$entry_path" ]; then
		return 0
	fi
	if is_our_launcher "$entry_path"; then
		return 0
	fi
	[ "$AER_FORCE" = "1" ]
}

select_bin_directory() {
	if [ -n "$AER_BIN_DIR" ]; then
		AER_BIN_DIR=$(absolutize_path "$AER_BIN_DIR")
		return 0
	fi
	for candidate_dir in "$HOME/.local/bin" "$HOME/bin" "$HOME/.bin" "$HOME/local/bin"; do
		case ":${PATH:-}:" in
			*":$candidate_dir:"*)
				if path_is_writable_or_creatable "$candidate_dir" && bin_entry_is_usable "$candidate_dir/aer"; then
					AER_BIN_DIR="$candidate_dir"
					return 0
				fi
				;;
		esac
	done
	AER_BIN_DIR="$HOME/.local/bin"
}

install_launcher() {
	mkdir -p "$AER_BIN_DIR"
	launcher_link_path="$AER_BIN_DIR/aer"
	if [ -e "$launcher_link_path" ] || [ -L "$launcher_link_path" ]; then
		if ! is_our_launcher "$launcher_link_path"; then
			if [ "$AER_FORCE" = "1" ]; then
				rm -f "$launcher_link_path"
			else
				error "Refusing to replace existing command at $launcher_link_path (use --force to overwrite)"
			fi
		fi
	fi
	ln -sfn "$AER_HOME/bin/aer" "$launcher_link_path" || error "Failed to create launcher at $launcher_link_path"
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
		*":$AER_BIN_DIR:"*) ON_PATH=1 ;;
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
	marker_start="# >>> aer installer >>>"
	marker_end="# <<< aer installer <<<"
	if [ -f "$profile_file" ] && grep -Fq "$marker_start" "$profile_file" 2>/dev/null; then
		PATH_UPDATED_PROFILE="$profile_file"
		return 0
	fi
	profile_tmp="$profile_file.aer.$$"
	if [ -f "$profile_file" ]; then
		cat "$profile_file" >"$profile_tmp" 2>/dev/null || true
	else
		: >"$profile_tmp" 2>/dev/null || true
	fi
	if {
		printf '\n%s\n' "$marker_start"
		if [ "$profile_file" = "$HOME/.config/fish/config.fish" ]; then
			printf 'fish_add_path "%s"\n' "$AER_BIN_DIR"
		else
			printf 'export PATH="%s:$PATH"\n' "$AER_BIN_DIR"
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
				AER_FORCE=1
				;;
			-h|--help)
				print_help
				exit 0
				;;
			-*)
				error "Unknown option: $1"
				;;
			*)
				if [ -n "$AER_VERSION" ]; then
					error "Multiple versions specified"
				fi
				AER_VERSION="$1"
				AER_VERSION_EXPLICIT=1
				;;
		esac
		shift
	done
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -n "$AER_VERSION" ]; then
	AER_VERSION_EXPLICIT=1
fi
parse_args "$@"
print_logo
detect_platform
check_required_commands

if [ -z "$AER_INSTALL_DIR" ]; then
	AER_INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/aer"
fi
if [ -z "$AER_NODE_DIR" ]; then
	AER_NODE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/aer-node"
fi
AER_HOME=$(absolutize_path "$AER_INSTALL_DIR")
AER_NODE_HOME=$(absolutize_path "$AER_NODE_DIR")
TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/aer-install.XXXXXX")
if [ -n "$AER_BIN_DIR" ]; then
	AER_BIN_DIR=$(absolutize_path "$AER_BIN_DIR")
fi

run_step "Resolve aer release" resolve_release_version
printf '  Target: aer %s (linux-%s)\n' "$AER_VERSION" "$AER_ARCH"

run_step "Check existing installation" check_existing_install
if [ "$ALREADY_INSTALLED" = "1" ]; then
	printf '\naer %s is already installed at %s\n' "$AER_VERSION" "$AER_HOME"
	if [ -x "$AER_HOME/bin/aer" ]; then
		printf 'Run: %s\n' "$AER_HOME/bin/aer"
	fi
	printf 'Use --force to reinstall.\n'
	exit 0
fi
if [ "$SKIP_DOWNGRADE" = "1" ]; then
	printf '\naer %s is already installed at %s (latest release is %s)\n' "$PREVIOUS_VERSION" "$AER_HOME" "$AER_VERSION"
	if [ -x "$AER_HOME/bin/aer" ]; then
		printf 'Run: %s\n' "$AER_HOME/bin/aer"
	fi
	printf 'Not downgrading. Use --force or specify a version to reinstall.\n'
	exit 0
fi
if [ -n "$PREVIOUS_VERSION" ] && [ "$PREVIOUS_VERSION" != "$AER_VERSION" ]; then
	printf '  Updating aer %s -> %s\n' "$PREVIOUS_VERSION" "$AER_VERSION"
fi

run_step "Prepare Node.js runtime" prepare_node
if [ "$NODE_SOURCE" = "standalone" ]; then
	printf '  Node.js: %s (installed at %s)\n' "$NODE_SOURCE_VERSION" "$AER_NODE_HOME/current"
else
	printf '  Node.js: %s (system)\n' "$NODE_SOURCE_VERSION"
fi

run_live_step "Download release archive" download_release
run_step "Verify SHA256 checksum" verify_release
run_step "Install aer and run smoke test" install_release
run_step "Configure launcher and PATH" finish_install

if [ -n "$PREVIOUS_VERSION" ] && [ "$PREVIOUS_VERSION" != "$AER_VERSION" ]; then
	install_verb="updated"
else
	install_verb="installed"
fi
printf '\n%s%s aer %s %s successfully!%s\n' "$GREEN" "$BOLD" "$AER_VERSION" "$install_verb" "$RESET"
printf '  Install: %s\n' "$AER_HOME"
if [ "$ON_PATH" = "1" ]; then
	printf '  Run:     aer\n'
else
	printf '  Run:     %s\n' "$AER_BIN_DIR/aer"
	if [ -n "$PATH_UPDATED_PROFILE" ]; then
		printf '  Added %s to PATH in %s\n' "$AER_BIN_DIR" "$PATH_UPDATED_PROFILE"
		printf '  Reload your shell or run: . "%s"\n' "$PATH_UPDATED_PROFILE"
	else
		printf '  Add to PATH: export PATH="%s:$PATH"\n' "$AER_BIN_DIR"
	fi
fi
