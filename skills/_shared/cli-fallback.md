## If the chiron tools are unavailable

Run the same tools, with the same rules, through the plugin's CLI: `node <plugin root>/cli/chiron.js <command> --project <dir> --json '<object>'`. The command is the tool name without `chiron_`, with hyphens (`chiron_attempt_record` becomes `attempt-record`); `chiron.js schema <command>` prints the exact input. Output is one JSON line: read `ok`, and on an error follow `error.hint`. `chiron.js doctor` diagnoses an install. Never record evidence by editing `.chiron/` files directly.
