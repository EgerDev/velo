set -eu
package=../main/node_modules/@tile-preview/measure
mkdir -p "$package"
printf '%s\n' '{"name":"@tile-preview/measure","version":"1.9.0"}' > "$package/package.json"
cp record.cjs "$package/"
cat > "$package/index.js" <<'JS'
require("./record.cjs")({loaded:"1.9.0"});
module.exports = (text) => text.length;
JS
