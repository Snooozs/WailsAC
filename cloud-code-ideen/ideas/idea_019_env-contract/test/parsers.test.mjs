import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCompose, parseDockerfile, parseDotenv, referencesIn, scalar } from './load.mjs'

test('referencesIn: plain, default and required substitutions, several per line, none in plain text', () => {
  assert.deepEqual(referencesIn('${A}'), [{ name: 'A', form: 'plain', fallback: null }])
  assert.deepEqual(referencesIn('${A-x}'), [{ name: 'A', form: 'default', fallback: 'x' }])
  assert.deepEqual(referencesIn('${A:-x y}'), [{ name: 'A', form: 'default', fallback: 'x y' }])
  assert.deepEqual(referencesIn('${A:-}'), [{ name: 'A', form: 'default', fallback: '' }])
  assert.deepEqual(referencesIn('${A?no}'), [{ name: 'A', form: 'required', fallback: null }])
  assert.deepEqual(referencesIn('${A:?set A in .env}'), [{ name: 'A', form: 'required', fallback: null }])
  assert.deepEqual(referencesIn('postgres://u:${PW}@${HOST:-db}/x').map((r) => `${r.name}:${r.form}`), ['PW:plain', 'HOST:default'])
  assert.deepEqual(referencesIn('plain $A and {B} and ${1X}'), [])
  assert.deepEqual(referencesIn('${a_b9}').map((r) => r.name), ['a_b9'])
  assert.deepEqual(referencesIn(''), [])
})

test('scalar: quotes and trailing comments come off, a hash without a space in front stays', () => {
  assert.equal(scalar('  plain  '), 'plain')
  assert.equal(scalar('"quoted # not a comment"'), 'quoted # not a comment')
  assert.equal(scalar("'single' # comment"), 'single')
  assert.equal(scalar('"unterminated'), 'unterminated')
  assert.equal(scalar('value # comment'), 'value')
  assert.equal(scalar('http://host/#frag'), 'http://host/#frag')
  assert.equal(scalar('value\t# tab comment'), 'value')
  assert.equal(scalar(''), '')
  assert.equal(scalar('""'), '')
})

const SERVICES = `name: demo
# comment between
services:
  one:
    image: x
    environment:
      A: 1
      B: "two" # trailing
      # comment inside
      C: \${C}

      D: \${D:-fallback}
    ports: ["1:1"]
  two:
    environment:
      - E=5
      - F
      - G="six"
    build:
      context: .
      args:
        H: \${H}
        I: "9"
      target: runner
  three:
    env_file: .env.a
  four:
    env_file:
      - .env.b
      - ".env.c"
    environment:
      J: j
volumes:
  data:
`

test('parseCompose: services, map and list environments, build args, env_file in its three forms', () => {
  const { services, notes } = parseCompose(SERVICES)
  assert.deepEqual(Object.keys(services), ['one', 'two', 'three', 'four'])
  assert.deepEqual(services.one.environment, { A: '1', B: 'two', C: '${C}', D: '${D:-fallback}' })
  assert.deepEqual(services.two.environment, { E: '5', F: '', G: 'six' })
  assert.deepEqual(services.two.buildArgs, { H: '${H}', I: '9' })
  assert.deepEqual(services.three.envFile, ['.env.a'])
  assert.deepEqual(services.four.envFile, ['.env.b', '.env.c'])
  assert.deepEqual(services.four.environment, { J: 'j' })
  assert.deepEqual(notes, [])
})

test('parseCompose: the block of one key ends at the next key of the service, not at the end of the service', () => {
  const { services } = parseCompose(SERVICES)
  assert.deepEqual(Object.keys(services.one.environment), ['A', 'B', 'C', 'D'])
  assert.deepEqual(services.one.buildArgs, {})
  assert.deepEqual(services.one.envFile, [])
  assert.deepEqual(Object.keys(services.two.environment), ['E', 'F', 'G'])
})

test('parseCompose: references carry their one-based line, comments are not read, every service gets only its own', () => {
  const { services } = parseCompose(SERVICES)
  const lines = SERVICES.split('\n')
  for (const service of Object.values(services)) for (const r of service.references) assert.ok(lines[r.line - 1].includes(`\${${r.name}`), `${service.name} ${r.name} line ${r.line}`)
  assert.deepEqual(services.one.references.map((r) => `${r.name}:${r.form}`), ['C:plain', 'D:default'])
  assert.deepEqual(services.two.references.map((r) => r.name), ['H'])
  assert.deepEqual(services.three.references, [])
  const commented = parseCompose('services:\n  a:\n    environment:\n      X: ${X} # ${Y}\n      # Z: ${Z}\n')
  assert.deepEqual(commented.services.a.references.map((r) => r.name), ['X'])
})

test('parseCompose: only the services block is read, and it ends at the next top-level key', () => {
  const text = 'services:\n  a:\n    environment:\n      A: 1\nnetworks:\n  b:\n    environment:\n      B: 2\n'
  const { services } = parseCompose(text)
  assert.deepEqual(Object.keys(services), ['a'])
  assert.deepEqual(services.a.environment, { A: '1' })
})

test('parseCompose: the last service is closed at the end of the file', () => {
  const { services } = parseCompose('services:\n  a:\n    environment:\n      A: 1\n  b:\n    environment:\n      B: 2')
  assert.deepEqual(services.b.environment, { B: '2' })
})

test('parseCompose: what it does not understand is a note, not a missing variable', () => {
  assert.deepEqual(parseCompose('version: 3\n').notes, ['no `services:` block found'])
  const inline = parseCompose('services:\n  a:\n    environment: { A: 1 }\n')
  assert.match(inline.notes.join('\n'), /a: environment is written inline and is not read/)
  const odd = parseCompose('services:\n  a:\n    environment:\n      ??? what\n    build:\n      args:\n        !!! no\n')
  assert.equal(odd.notes.length, 2)
  assert.match(odd.notes[0], /^a: line 4 of the environment block is not understood: \?\?\? what$/)
  assert.match(odd.notes[1], /^a: line 7 of build\.args is not understood: !!! no$/)
})

test('parseCompose: a key at another indentation is not an environment key, a service name may carry dots and dashes', () => {
  const { services } = parseCompose('services:\n  my-app.v2:\n    deploy:\n      environment:\n        A: 1\n    environment:\n      B: 2\n')
  assert.deepEqual(services['my-app.v2'].environment, { B: '2' })
  const comment = parseCompose('services:\n  a: # the service\n    environment:\n      A: 1\n')
  assert.deepEqual(Object.keys(comment.services), ['a'])
})

test('parseCompose: build given as a plain string has no args, build args as a list work', () => {
  const list = parseCompose('services:\n  a:\n    build:\n      args:\n        - X=1\n        - Y\n')
  assert.deepEqual(list.services.a.buildArgs, { X: '1', Y: '' })
  const none = parseCompose('services:\n  a:\n    build: .\n    environment:\n      A: 1\n')
  assert.deepEqual(none.services.a.buildArgs, {})
  assert.deepEqual(none.services.a.environment, { A: '1' })
})

test('parseCompose: an empty block takes nothing from the key that follows it, a long unreadable line is cut at 60 characters', () => {
  const empty = parseCompose('services:\n  a:\n    environment:\n    image: x\n    build:\n    env_file:\n    ports: [1]\n')
  assert.deepEqual(empty.services.a, { name: 'a', environment: {}, buildArgs: {}, envFile: [], references: [] })
  assert.deepEqual(empty.notes, [])
  const long = parseCompose(`services:\n  a:\n    environment:\n      ${'?'.repeat(100)}\n    build:\n      args:\n        ${'!'.repeat(100)}\n`)
  assert.deepEqual(long.notes.map((n) => n.split(': ').pop().length), [60, 60])
})

test('parseCompose: a blank line inside a block does not end it, and a block ends at the first line indented less than its items', () => {
  const { services } = parseCompose('services:\n  a:\n    environment:\n      A: 1\n\n      B: 2\n    image: x\n      C: 3\n')
  assert.deepEqual(services.a.environment, { A: '1', B: '2' })
})

test('parseCompose: a comment after a key does not turn the block into an inline value', () => {
  const text = 'services:\n  a:\n    environment: # the variables\n      A: 1\n    build: # how\n      args: # build time\n        B: 2\n    env_file: # files\n      - .env\n'
  const { services, notes } = parseCompose(text)
  assert.deepEqual(notes, [])
  assert.deepEqual(services.a.environment, { A: '1' })
  assert.deepEqual(services.a.buildArgs, { B: '2' })
  assert.deepEqual(services.a.envFile, ['.env'])
})

test('parseCompose: build args are the ones directly under build; blank lines and comments inside them are fine', () => {
  const nested = parseCompose('services:\n  a:\n    build:\n      cache_from:\n        args:\n          - X=1\n')
  assert.deepEqual(nested.services.a.buildArgs, {})
  assert.deepEqual(nested.notes, [])
  const spaced = parseCompose('services:\n  a:\n    build:\n      args:\n        A: 1\n\n        # note\n        B: 2\n')
  assert.deepEqual(spaced.services.a.buildArgs, { A: '1', B: '2' })
  assert.deepEqual(spaced.notes, [])
})

test('parseCompose: env_file with an empty or trailing-comma list, services written as a flow mapping', () => {
  assert.deepEqual(parseCompose('services:\n  a:\n    env_file: []\n').services.a.envFile, [])
  assert.deepEqual(parseCompose('services:\n  a:\n    env_file: [.one, ]\n').services.a.envFile, ['.one'])
  assert.deepEqual(parseCompose('services: {}\n').notes, ['no `services:` block found'])
})

test('parseCompose: Windows line endings read like Unix ones, with the same line numbers', () => {
  const unix = parseCompose(SERVICES)
  const windows = parseCompose(SERVICES.replace(/\n/g, '\r\n'))
  assert.deepEqual(windows, unix)
  const lines = SERVICES.split('\n')
  assert.ok(windows.services.one.references.every((r) => lines[r.line - 1].includes('${' + r.name)))
})

test('parseCompose: inline env_file list and a service with nothing in it', () => {
  const { services } = parseCompose('services:\n  a:\n    env_file: [.one, ".two"]\n  b:\n    image: x\n')
  assert.deepEqual(services.a.envFile, ['.one', '.two'])
  assert.deepEqual(services.b, { name: 'b', environment: {}, buildArgs: {}, envFile: [], references: [] })
})

test('parseDotenv: active and commented-out entries with their lines; prose comments and lower case names are not entries', () => {
  const text = '# header\nA=1\n  B = spaced\nC= padded \n# D=2\n#E=3\n# not an entry\nlower=1\n\nF=a=b\nG=\n'
  assert.deepEqual(parseDotenv(text), [
    { name: 'A', value: '1', line: 2, commented: false },
    { name: 'C', value: 'padded', line: 4, commented: false },
    { name: 'D', value: '2', line: 5, commented: true },
    { name: 'E', value: '3', line: 6, commented: true },
    { name: 'F', value: 'a=b', line: 10, commented: false },
    { name: 'G', value: '', line: 11, commented: false },
  ])
})

test('parseDotenv: names with digits, padding after the equals sign, indented lines and Windows line endings', () => {
  assert.deepEqual(parseDotenv('AB2C=1\n# X9=  padded \n  PADDED=2\nCRLF=3\r\n# C4=4\r\n').map((e) => `${e.name}:${e.value}:${e.commented}:${e.line}`), ['AB2C:1:false:1', 'X9:padded:true:2', 'PADDED:2:false:3', 'CRLF:3:false:4', 'C4:4:true:5'])
})

test('parseDockerfile: ENV in both syntaxes, several pairs on a line, ARG with and without default', () => {
  const text = 'FROM node:22\nENV A=1\nENV B="two words" C=3\nENV OLD value with spaces\nARG X\nARG Y=5\nRUN echo ENV Z=1\n  ENV INDENTED=1\n'
  const parsed = parseDockerfile(text)
  assert.deepEqual(parsed.env, { A: '1', B: 'two words', C: '3', OLD: 'value with spaces', INDENTED: '1' })
  assert.deepEqual(parsed.args, ['X', 'Y'])
  assert.deepEqual(parseDockerfile(''), { env: {}, args: [] })
  assert.deepEqual(parseDockerfile('ENV 9LIVES=1 OK=2\nENV 7UP=3').env, { OK: '2' })
})
