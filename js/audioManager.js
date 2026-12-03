let audioContext = null;
let isAudioContextResumedByGesture = false;

export function initAudioContext() {
   if (!audioContext) {
       try {
           audioContext = new (window.AudioContext || window.webkitAudioContext)();
           if (audioContext.state === 'suspended') {
               // Wait for gesture to resume
               const resumeHandler = () => {
                   resumeAudioContextOnGesture().then(() => {
                       document.body.removeEventListener('click', resumeHandler, { once: true });
                       document.body.removeEventListener('touchend', resumeHandler, { once: true });
                   });
               };
               document.body.addEventListener('click', resumeHandler, { once: true });
               document.body.addEventListener('touchend', resumeHandler, { once: true });


           } else {
               isAudioContextResumedByGesture = true;
           }
           console.log("AudioContext initialized. State:", audioContext.state);
       } catch (e) {
           console.error("Web Audio API is not supported", e);
           alert("Web Audio API not supported. Audio features disabled.");
       }
   }
   return audioContext;
}


export function getAudioContext() {
   return audioContext || initAudioContext();
}


export async function resumeAudioContextOnGesture() {
   if (audioContext && audioContext.state === 'suspended' && !isAudioContextResumedByGesture) {
       try {
           await audioContext.resume();
           isAudioContextResumedByGesture = true;
           console.log("AudioContext resumed by user gesture.");
       } catch (e) {
           console.error("Error resuming AudioContext:", e);
       }
   }
}


export function isAudioReady() {
   return audioContext && isAudioContextResumedByGesture;
}
