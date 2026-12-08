# Vendored node-gyp

`node-gyp-12.4.0-tar8.tgz` is the upstream npm package with the streaming extraction change from [nodejs/node-gyp#3396](https://github.com/nodejs/node-gyp/pull/3396) backported to 12.4.0. The package includes its upstream MIT license. The backport must already be present when npm runs the `node-pty` install script on platforms that need a native build.

To regenerate the package, download `node-gyp@12.4.0` with `npm pack --ignore-scripts`. Verify the upstream tarball against this SHA-512 integrity value.

```text
sha512-OMcPNvqTCFUnNaBlmdgq+lfNqY7gTiSmNRDjY3uAXRyudeKZEZxu3CLtjMQrx4zZxCX2b/mpNqTtwuCJgXhHkw==
```

Extract it to a temporary directory, run `node scripts/prepare-node-gyp.cjs <extracted-package-directory>`, and repack that directory with `npm pack --ignore-scripts`. Replace the vendored tarball and regenerate `package-lock.json`. Remove the backport when `@electron/rebuild` uses an upstream release with tar 8 support.
