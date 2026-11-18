import {describe,expect,it} from 'vitest';
import {boundedCompletion,MockLlmProvider,riskExplanation,statementIntent,type LlmProvider} from '../src/infrastructure/llm.js';
describe('provider independent bounded model contracts',()=>{
  it('runs offline without credentials and produces strict supported JSON',async()=>{
    const provider=new MockLlmProvider();
    expect(statementIntent.parse(await boundedCompletion(provider,'statement',{question:'How much did I receive between 2026-01-01 and 2026-01-31?'}))).toMatchObject({type:'total_received'});
    expect(riskExplanation.parse(await boundedCompletion(provider,'risk',{rule:'velocity',lastTenTransfers:[]})).label).toBe('review');
  });
  it('rejects executable SQL, account scopes and unsupported intents',()=>{
    for(const value of [{type:'sql',sql:'SELECT * FROM users'},{type:'count',from:'2026-01-01',to:'2026-01-02',accountIds:['1']}])expect(statementIntent.safeParse(value).success).toBe(false);
  });
  it('requires two sentences and a single allowed label',()=>{
    expect(riskExplanation.safeParse({explanation:'Only one sentence.',label:'review'}).success).toBe(false);
    expect(riskExplanation.safeParse({explanation:'One. Two.',label:['review','likely_ok']}).success).toBe(false);
    expect(riskExplanation.safeParse({explanation:'One. Two.',label:'release'}).success).toBe(false);
  });
  it('enforces input/output limits and handles invalid JSON',async()=>{
    const provider:LlmProvider={name:'test',complete:async()=>'{'};
    await expect(boundedCompletion(provider,'risk',{text:'x'.repeat(16001)})).rejects.toMatchObject({code:'LLM_INPUT_TOO_LARGE'});
    await expect(boundedCompletion(provider,'risk',{})).rejects.toMatchObject({code:'LLM_INVALID_JSON'});
    await expect(boundedCompletion({name:'test',complete:async()=> 'x'.repeat(4097)},'risk',{})).rejects.toMatchObject({code:'LLM_OUTPUT_TOO_LARGE'});
  });
  it('bounds provider latency and signals cancellation',async()=>{
    let cancelled=false;const provider:LlmProvider={name:'test',complete:async(_request,signal)=>{
      signal.addEventListener('abort',()=>{cancelled=true;});return new Promise<string>(()=>{});
    }};
    await expect(boundedCompletion(provider,'risk',{},10)).rejects.toMatchObject({code:'LLM_TIMEOUT'});expect(cancelled).toBe(true);
  });
});
