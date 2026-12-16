# pharn-guard

Pharn Guard (the `pharn-gate` npm package through 0.14.0) is a CLI and GitHub Action that checks whether AI coding agents
can safely work in a repo: diff coverage of the change under review, whether the change weakened the tests, committed
secrets in agent configs, hidden prompt injections, risky dependencies, and an inventory of agent setup files.

```sh
npx vitest run --coverage --coverage.reporter=lcov
npx pharn-guard check
```

Pharn Guard needs Node 24 or later. It reads your coverage report and the git history of the repository it runs in, and
it makes no network call of its own. The CLI exits 0 on pass or warn, 1 on fail and 2 on a usage or runtime error. The
package also provides the `pharn-gate` and `pharn-ci` commands until 1.0, replacing the deprecated `pharn-gate` and
`pharn-ci` npm packages. The report's `tool.name` is `pharn-guard` from 0.16.0; 0.14.0 to 0.15.0 wrote `pharn-gate`
and earlier releases `pharn-ci`.

`npm audit signatures` checks only the packages installed in the project it runs in, so to verify a copy, install the
same version in a project (`npm install --save-dev pharn-guard@<version>`) and run `npm audit signatures` there. A
version published by the release workflow carries a provenance attestation that links the workflow run and the commit.
The first versions, `0.0.0-stage` and `0.0.0`, are placeholders published by hand to hold the name: they have nothing to
run and carry none. A version the owner published by hand from the tarball the workflow built carries none either,
because npm's Trusted Publishing rejects the workflow's token ([npm/cli#9969](https://github.com/npm/cli/issues/9969));
the release notes of each version say which it is.

- [Source and issues](https://github.com/pharn-dev/pharn-guard)
- [CLI reference](https://github.com/pharn-dev/pharn-guard/blob/main/docs/cli.md)
- [Security policy](https://github.com/pharn-dev/pharn-guard/blob/main/SECURITY.md)
- [License (Apache-2.0)](https://github.com/pharn-dev/pharn-guard/blob/main/LICENSE)
