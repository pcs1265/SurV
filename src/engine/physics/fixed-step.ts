// Simulation time is owned by the caller, independently of presentation.
// A blocked tick is not consumed; a long frame retains its backlog rather
// than silently advancing time without integrating the intervening states.
export function createFixedStep(stepSeconds=1/120,maxSteps=8){
  if(!Number.isFinite(stepSeconds)||stepSeconds<=0||!Number.isSafeInteger(maxSteps)||maxSteps<1)
    throw new RangeError('Invalid fixed step configuration');
  let accumulator=0,tick=0;
  return {
    advance(elapsedSeconds:number,step:(dt:number,tick:number)=>boolean|void){
      if(!Number.isFinite(elapsedSeconds)||elapsedSeconds<0||!Number.isFinite(accumulator+elapsedSeconds))
        throw new RangeError('Invalid physics elapsed time');
      accumulator+=elapsedSeconds;
      let steps=0,blocked=false;
      const epsilon=stepSeconds*1e-10;
      while(steps<maxSteps&&accumulator+epsilon>=stepSeconds){
        if(!Number.isSafeInteger(tick+1))throw new RangeError('Physics tick overflow');
        if(step(stepSeconds,tick+1)===false){blocked=true;break;}
        accumulator=Math.max(0,accumulator-stepSeconds);tick++;steps++;
      }
      const pending=Math.floor((accumulator+epsilon)/stepSeconds);
      return {steps,tick,timeSeconds:tick*stepSeconds,blocked,pending,
        // Never extrapolate presentation while a backlog remains.
        alpha:Math.min(1,accumulator/stepSeconds)};
    },
    reset(){accumulator=0;tick=0;},
    get tick(){return tick;},
  };
}
