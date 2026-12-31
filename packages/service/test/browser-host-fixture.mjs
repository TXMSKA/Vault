// `vault browser-host` as a process of its own, answering the made-up extension id of the tests.
import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import { browserHost } from "../../cli/src/browser-host.ts";

process.exitCode = await browserHost(["chrome-extension://testextension/"], { home: process.env.VAULT_HOME, ids: ["testextension"], input: process.stdin, output: frame => process.stdout.write(frame) });
