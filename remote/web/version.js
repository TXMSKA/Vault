// The product version, the same as the package's (test/release.mjs checks it).
export const VERSION = '1.0.0-beta.9';
/** As the person reads it, as the command line shows it: "1.0.0 beta (build 3)". */
export const versionLabel = (v = VERSION) => v.replace(/-beta\.(\d+)$/, ' beta (build $1)');
