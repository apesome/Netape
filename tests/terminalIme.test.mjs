import test from 'node:test';
import assert from 'node:assert/strict';
import {installImeShiftCommit} from '../src/terminalIme.ts';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture() {
  const win = new EventTarget();
  globalThis.window = win;
  const textarea = new EventTarget();
  textarea.value = '';
  const sent=[];
  const guard=installImeShiftCommit(textarea, text => sent.push(text));
  return {win,textarea,sent,guard};
}

test('commits ASCII composition when xterm does not emit the IME tail',async t=>{
  const {textarea,sent,guard}=fixture();
  t.after(()=>{guard.dispose();delete globalThis.window;});
  textarea.value='hello';
  textarea.dispatchEvent(Object.assign(new Event('compositionstart'),{data:''}));
  textarea.dispatchEvent(Object.assign(new Event('compositionupdate'),{data:'hello'}));
  textarea.dispatchEvent(Object.assign(new Event('compositionend'),{data:'hello'}));
  await wait(90);
  assert.deepEqual(sent,['hello']);
});

test('does not duplicate text already emitted by xterm',async t=>{
  const {textarea,sent,guard}=fixture();
  t.after(()=>{guard.dispose();delete globalThis.window;});
  textarea.value='world';
  textarea.dispatchEvent(Object.assign(new Event('compositionstart'),{data:''}));
  textarea.dispatchEvent(Object.assign(new Event('compositionend'),{data:'world'}));
  guard.noteTerminalData('world');
  await wait(90);
  assert.deepEqual(sent,[]);
});

test('leaves Chinese text to xterm',async t=>{
  const {textarea,sent,guard}=fixture();
  t.after(()=>{guard.dispose();delete globalThis.window;});
  textarea.value='中文';
  textarea.dispatchEvent(Object.assign(new Event('compositionstart'),{data:''}));
  textarea.dispatchEvent(Object.assign(new Event('compositionend'),{data:'中文'}));
  await wait(90);
  assert.deepEqual(sent,[]);
});

test('commits composition on Shift keyup when IME suppresses compositionend',async t=>{
  const {win,textarea,sent,guard}=fixture();
  t.after(()=>{guard.dispose();delete globalThis.window;});
  textarea.value='abc';
  textarea.dispatchEvent(Object.assign(new Event('compositionstart'),{data:''}));
  textarea.dispatchEvent(Object.assign(new Event('compositionupdate'),{data:'abc'}));
  win.dispatchEvent(Object.assign(new Event('keyup'),{key:'Shift',code:'ShiftLeft',ctrlKey:false}));
  await wait(90);
  assert.deepEqual(sent,['abc']);
});

test('commits ASCII input emitted for a composition change',async t=>{
  const {win,textarea,sent,guard}=fixture();
  t.after(()=>{guard.dispose();delete globalThis.window;});
  textarea.value='xyz';
  win.dispatchEvent(Object.assign(new Event('input'),{data:'xyz',isComposing:false,inputType:'insertCompositionText'}));
  await wait(90);
  assert.deepEqual(sent,['xyz']);
});

test('commits repeated compositions even when the IME omits compositionstart',async t=>{
  const {textarea,sent,guard}=fixture();
  t.after(()=>{guard.dispose();delete globalThis.window;});
  const cycle=async()=>{
    textarea.value='abc';
    textarea.dispatchEvent(Object.assign(new Event('compositionupdate'),{data:'abc'}));
    textarea.dispatchEvent(Object.assign(new Event('compositionend'),{data:'abc'}));
    await wait(90);
  };
  await cycle();
  await cycle();
  assert.deepEqual(sent,['abc','abc']);
});
