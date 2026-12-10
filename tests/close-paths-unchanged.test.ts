import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/**
 * PR #157 adds Close apps… on top of Sofa's close; it changes none of it. The panel's Close app
 * (apps:close), screen-in-screen's Close second screen (closePipKeeping), restartAt, Exit
 * (launcher:close), quitting, and AppManager's close, closeStarted and closeSession are each as
 * they were on main at a10a7af (`git diff a10a7af -- src/main/apps.ts` is empty).
 * Changed one of them on purpose? Put its new hash here.
 */
const MAIN_A10A7AF: Record<string, string> = {
  closePipKeeping: 'a79fe7650e2db4ecf118fa7340f18672a03225a3b492b9fb518d90dc7df47383',
  restartAt: '6f8b08acf20cafe3d739d9180deeb9dac8c463979142d2a76874aabdbe17d769',
  'apps:close': '8314acce148643af6f7162e57595404fcdd36acb75f9a62f902122ec405b12c9',
  'launcher:close': 'cc358d48c44bde33ffd4552ed665a6bb7a21d34fa9f3639857b3e043635e8fd8',
  quit: 'ffe992dbd06fc2980ab88fc0098baae517ed91ad3bcdc79753bf350c569735d9',
};

const MAIN_APPS: Record<string, string> = {
  close: '157e984298af78de21782fa6ea2dd7609d528e8fffcc688babbdf6e8711ea7f8',
  closeStarted: '70cffaf4ab542c287c7e1eddbb0aeb21fe4c6b84367a0df752d683fc4043015f',
  closeSession: '72af68e69935b1aa093636cbed3a1e6a1e0058b749171605c959c28d6eeda867',
};

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const parsed = (path: string): ts.SourceFile => ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);

function closePaths(): Record<string, string> {
  const index = parsed('src/main/index.ts');
  const found: Record<string, string> = {};
  for (const n of index.statements) {
    if (ts.isFunctionDeclaration(n) && (n.name?.text === 'closePipKeeping' || n.name?.text === 'restartAt')) found[n.name.text] = sha(n.getText(index));
    else if (!ts.isFunctionDeclaration(n) && n.getText(index).includes('apps.closeSession()')) found.quit = sha(n.getText(index));
  }
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'handle' && n.arguments[0] && ts.isStringLiteral(n.arguments[0])
      && (n.arguments[0].text === 'apps:close' || n.arguments[0].text === 'launcher:close')) found[n.arguments[0].text] = sha(n.getText(index));
    ts.forEachChild(n, visit);
  };
  visit(index);
  return found;
}

describe('Sofa’s own close paths are main’s, unchanged', () => {
  it('panel Close app, Close second screen, restartAt, Exit and quitting', () => {
    expect(closePaths()).toEqual(MAIN_A10A7AF);
  });

  it('AppManager’s close, closeStarted and closeSession', () => {
    const apps = parsed('src/main/apps.ts');
    const manager = apps.statements.find((n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === 'AppManager')!;
    const methods = Object.fromEntries(manager.members.filter(ts.isMethodDeclaration)
      .filter((m) => ['close', 'closeStarted', 'closeSession'].includes(m.name.getText(apps)))
      .map((m) => [m.name.getText(apps), sha(m.getText(apps))]));
    expect(methods).toEqual(MAIN_APPS);
  });
});
