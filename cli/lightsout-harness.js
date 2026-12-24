#!/usr/bin/env node
import { main } from '../src/cli.mjs';

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(err);
    process.exitCode = 3;
  }
);
