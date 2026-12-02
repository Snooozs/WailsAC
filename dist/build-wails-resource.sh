#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

use_obfuscator=true
for arg in "$@"; do
    case "$arg" in
        --dev|--legacy-luraph) use_obfuscator=false ;;
        -h|--help)
            echo "Usage: $0 [--prod | --dev] [--legacy-luraph] [--out DIR]"
            exit 0
            ;;
    esac
done

if [[ "$use_obfuscator" == true ]]; then
    if [[ -z "${WAILS_OBFUSCATOR_BIN:-}" ]]; then
        obfuscator_repo="$PWD/../Wails-Obfuscator"
        target_dir="${CARGO_TARGET_DIR:-"$obfuscator_repo/target"}"
        export WAILS_OBFUSCATOR_BIN="$target_dir/release/WailsObfuscator"

        if [[ ! -x "$WAILS_OBFUSCATOR_BIN" ]]; then
            if [[ ! -f "$obfuscator_repo/Cargo.toml" ]]; then
                echo "Wails-Obfuscator checkout missing. Set WAILS_OBFUSCATOR_BIN or pass --legacy-luraph." >&2
                exit 1
            fi
            cargo build --locked --release --manifest-path "$obfuscator_repo/Cargo.toml" \
                --bin WailsObfuscator --target-dir "$target_dir"
        fi
    fi

    if [[ ! -f "$WAILS_OBFUSCATOR_BIN" || ! -x "$WAILS_OBFUSCATOR_BIN" ]]; then
        echo "Wails Obfuscator is not executable: $WAILS_OBFUSCATOR_BIN" >&2
        exit 1
    fi

    if ! obfuscator_help=$("$WAILS_OBFUSCATOR_BIN" --help 2>&1) || [[ "$obfuscator_help" != *"--minify"* ]]; then
        echo "Wails Obfuscator must support --minify. Set WAILS_OBFUSCATOR_BIN to a compatible binary or pass --legacy-luraph." >&2
        exit 1
    fi
fi

exec npm run build:resource -- "$@"
