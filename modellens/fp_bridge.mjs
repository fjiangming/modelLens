import {pathToFileURL} from 'node:url';
const {generateChallenges,loadDetector}=await import(pathToFileURL(process.argv[2]).href);

let input = '';
for await (const chunk of process.stdin) input += chunk;
const {action, snapshot, outputs=[], holds=[]} = JSON.parse(input);
if (action === 'challenges') {
  console.log(JSON.stringify(generateChallenges(3)));
} else {
  const fp = await loadDetector({source:snapshot});
  if (action === 'validate') {
    const empty = fp.analyze([{text:'No numeric response.',expected_count:300}]);
    if (empty.results.length) throw Error('Empty control received a ranking');
    for (const hold of holds) {
      const result=fp.analyze(hold.outputs);
      if (result.decision!=='scored' || result.prediction!==hold.model) throw Error('Retained reference regression');
    }
    console.log(JSON.stringify({builtAt:fp.builtAt, controls:holds.length+1}));
  } else {
    const analysis=fp.analyze(outputs);
    console.log(JSON.stringify({...analysis,results:analysis.results.slice(0,5)}));
  }
}
