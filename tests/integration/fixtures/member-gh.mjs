#!/usr/bin/env node
// Minimal GitHub surface used by this integration case. Git transport remains real.
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const command = args.slice(0,2).join(' ')
const store = process.env.GH_STATE
const state = JSON.parse(readFileSync(store,'utf8'))
const value = flag => args[args.indexOf(flag)+1]
const emit = value => console.log(typeof value === 'string' ? value : JSON.stringify(value))
switch (command) {
  case 'repo view': emit({hasIssuesEnabled:true, defaultBranchRef:{name:'main'}}); break
  case 'api user': if (state.offline) process.exit(1); emit('demo'); break
  case 'label create':
    if (!state.labels.includes(args[2])) state.labels.push(args[2])
    writeFileSync(store,JSON.stringify(state))
    break
  case 'pr list': emit(Object.values(state.pulls).filter(p=>!args.includes('--head') || p.headRefName===value('--head'))); break
  case 'issue list': emit([]); break
  case 'pr create': {
    const head = value('--head')
    if (state.pulls[head]) process.exit(1)
    const number = Object.keys(state.pulls).length+1
    const url = 'https://github.com/'+process.env.SUPERWIKI_TEST_REPO+'/pull/'+number
    state.pulls[head]={number,url,headRefName:head,isCrossRepository:false, title:value('--title'),
      updatedAt:new Date().toISOString(), state:'OPEN', labels:[], comments:[], files:[], mergeCommit:null}
    writeFileSync(store,JSON.stringify(state))
    emit(url)
    break
  }
  default: console.error('unsupported gh invocation',args); process.exit(2)
}
