# Use the installed compiler, without a package install or a shared writable cache.
mkdir -p node_modules
cp -R "$CASE_DIR/../../../../node_modules/typescript" node_modules/
printf 'node_modules/\n' > .gitignore
