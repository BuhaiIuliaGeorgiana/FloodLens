import test from 'node:test';
import assert from 'node:assert/strict';
import {safeReturnPath} from '../src/utils/eventInput.js';
test('login redirects stay inside the application',()=>{
 for(const path of ['https://other.test','//other.test','/\\other.test',null]) assert.equal(safeReturnPath(path),'/dashboard');
 assert.equal(safeReturnPath('/join'),'/join');
});
