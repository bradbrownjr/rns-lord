"""Open each bundled IGM with an isolated character; this is not a full playthrough."""
import os,sys,time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_bridge_integration import BridgeIntegrationTests
probe=BridgeIntegrationTests()
probe.setUp()
failures = []
names=['guessing game',"Barak",'Felicity', 'FreeWorld', 'Graveyard', 'Cavern', 'Lotto', 'Orphanage', 'Outhouse', 'Sandtiger', 'Team Lord', 'Cottage']
try:
 for index,name in enumerate(names):
  probe.ident=('{:032x}'.format(index+1))
  try:
   state=probe.advance_to(probe.send('open'), 'Enter the Realm')
   state=probe.step(state,'E');state=probe.step(state,'Y');state=probe.step(state,'Scout'+str(index));state=probe.step(state,'Y');state=probe.step(state,'M');state=probe.step(state,'K')
   state=probe.advance_to(state,'Forest');state=probe.step(state,'O')
   opts=state['pending']['options']; item=next(x for x in opts if name.lower() in x['label'].lower())
   state=probe.step(state,item['key'])
   p=state.get('pending')
   if state.get('ended') or p is None or 'unexpectedly' in state.get('text','').lower(): raise RuntimeError('No usable prompt')
   print(name+': opened, '+p['kind']+' input',flush=True)
   time.sleep(.26);result=probe.send('close',session=state['session'])
   if not result.get('closed'): raise RuntimeError('Close failed '+str(result))
  except Exception as e:
   failures.append(name)
   print(name+': FAILED '+str(e),flush=True)
finally:
 probe.tearDown()

if failures:
 raise SystemExit('Some expansions did not open: ' + ', '.join(failures))
