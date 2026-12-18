'use strict';

// Import the standard runner before adding the trusted project's import paths.
// Use an explicit list from the workbench, including tests in non-package dirs.
const pythonRunner=String.raw`
import sys, os, importlib.util, json, unittest

def offline(event, args):
    if event.startswith(("socket.", "subprocess.", "os.exec", "os.spawn")) or event == "os.system":
        raise PermissionError("Local unittest does not run network or child process operations")

sys.addaudithook(offline)
token, manifest = sys.argv[1:]
sys.argv[:] = ["unittest"]
root = os.getcwd()
files = json.loads(manifest)
sys.path.extend([root, os.path.join(root, "src")])
suite = unittest.TestSuite()
for filename in files:
    target = os.path.join(root, *filename.split("/"))
    name = filename[:-3].replace("/", ".")
    spec = importlib.util.spec_from_file_location(name, target)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    suite.addTest(unittest.defaultTestLoader.loadTestsFromModule(module))

result = unittest.TextTestRunner(verbosity=2).run(suite)
summary = {"files":len(files), "executed":result.testsRun, "skipped":len(result.skipped),
           "failures":len(result.failures) + len(result.errors) + len(result.unexpectedSuccesses),
           "expectedFailures":len(result.expectedFailures), "successful":result.wasSuccessful()}
print("\nAgentDeck.unittest." + token + " " + json.dumps(summary), flush=True)
raise SystemExit(0 if result.wasSuccessful() else 1)
`;

function testObserver(entry,token,packages) {
  const prefix='AgentDeck.unittest.'+token+' ';
  const go=new Map(packages.map(name=>[name,{active:new Set(),passed:0,done:false}]));
  let pending='',invalid=false,python=null,executed=0,passed=0,skipped=0,failures=0;
  const count=value=>Number.isSafeInteger(value) && value>=0;
  const line=text=>{
    if(!text.trim() || invalid) return;
    try {
      if(entry.kind==='python') {
        if(!text.startsWith(prefix)) return;
        if(python) {invalid=true;return;}
        python=JSON.parse(text.slice(prefix.length));
        if(python.files!==entry.files.length ||
           ![python.executed,python.skipped,python.failures,python.expectedFailures].every(count)) {invalid=true;return;}
        ({executed,skipped,failures}=python);
        passed=Math.max(0,executed-skipped-failures-python.expectedFailures);
        return;
      }
      const {Action,Package,Test}=JSON.parse(text);
      const pkg=go.get(Package);
      if(!pkg || !['run','pass','skip','fail'].includes(Action)) return;
      if(!Test) {
        if(Action==='pass' && !pkg.done) pkg.done=true;
        else invalid=true;
      } else if(Action==='run') {
        if(pkg.done || pkg.active.has(Test) || ++executed>100000) invalid=true;
        else pkg.active.add(Test);
      } else {
        if(!pkg.active.delete(Test)) invalid=true;
        else if(Action==='pass') {passed++;pkg.passed++;}
        else if(Action==='skip') skipped++;
        else failures++;
      }
    } catch {invalid=true;}
  };
  return {
    push(chunk) {
      if(invalid) return;
      const lines=(pending+chunk).split('\n');
      pending=lines.pop();
      if(pending.length>256*1024) {invalid=true;pending='';return;}
      for(const text of lines) line(text);
    },
    finish() {
      if(pending) line(pending);
      const ended=entry.kind==='python'?python?.successful===true:
        go.size>0 && [...go.values()].every(pkg=>pkg.done && pkg.passed>0 && !pkg.active.size);
      return {executed,passed,skipped,failures,complete:Boolean(ended && !invalid && passed>0 &&
        !failures && !skipped && executed===passed)};
    },
  };
}

module.exports={pythonRunner,testObserver};
