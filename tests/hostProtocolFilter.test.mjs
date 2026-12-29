import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveHostProtocol,resolveTransferProtocol} from '../src/hostProtocolFilter.ts';

const protocols=[
  {id:'SSH',canTransfer:true},{id:'Telnet'},{id:'Local'},{id:'FTP',canTransfer:true},
  {id:'SMB',canTransfer:true},{id:'Serial'},
];

test('host views resolve the same available protocol selection',()=>{
  for(const selected of protocols){
    assert.equal(resolveHostProtocol(selected.id,protocols),selected.id);
  }
  assert.equal(resolveHostProtocol('ftp',protocols),'FTP');
  assert.equal(resolveHostProtocol('missing',protocols),'SSH');
});

test('transfer selection follows transferable types and falls back to SSH otherwise',()=>{
  assert.equal(resolveTransferProtocol('SSH',protocols),'SSH');
  assert.equal(resolveTransferProtocol('FTP',protocols),'FTP');
  assert.equal(resolveTransferProtocol('smb',protocols),'SMB');
  for(const selected of ['Telnet','Local','Serial','missing']) {
    assert.equal(resolveTransferProtocol(selected,protocols),'SSH');
  }
});
