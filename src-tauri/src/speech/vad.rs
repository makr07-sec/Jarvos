// Is somebody speaking right now? Silero VAD, a tiny ONNX model, answers with
// a probability for every 32 ms of sound. The webview decides from these when
// a sentence starts and ends (frontend/src/conversation/ear.ts).

use super::{err, session};
use ort::inputs;
use ort::session::Session;
use ort::value::TensorRef;
use std::path::Path;

/// Samples per step at 16 kHz, and what the model wants to see of the step before.
pub const FRAME: usize = 512;
const CONTEXT: usize = 64;
const STATE: usize = 2 * 128;

pub struct Vad {
    model: Session,
    state: Vec<f32>,
    context: Vec<f32>,
    /// Samples that didn't fill a step yet.
    rest: Vec<f32>,
}

impl Vad {
    pub fn load(file: &Path) -> Result<Self, String> {
        Ok(Self { model: session(file, 1)?, state: vec![0.0; STATE], context: vec![0.0; CONTEXT], rest: vec![] })
    }

    pub fn reset(&mut self) {
        self.state.fill(0.0);
        self.context.fill(0.0);
        self.rest.clear();
    }

    /// One probability for every full step in `samples` (16 kHz, -1..1).
    pub fn feed(&mut self, samples: &[f32]) -> Result<Vec<f32>, String> {
        self.rest.extend_from_slice(samples);
        let mut out = Vec::with_capacity(self.rest.len() / FRAME);
        while self.rest.len() >= FRAME {
            let step: Vec<f32> = self.rest.drain(..FRAME).collect();
            let mut input = self.context.clone();
            input.extend_from_slice(&step);
            self.context.copy_from_slice(&step[FRAME - CONTEXT..]);
            let rate = [16_000i64];
            let outputs = self
                .model
                .run(inputs![
                    "input" => TensorRef::from_array_view((vec![1i64, input.len() as i64], input.as_slice())).map_err(err)?,
                    "state" => TensorRef::from_array_view((vec![2i64, 1, 128], self.state.as_slice())).map_err(err)?,
                    "sr" => TensorRef::from_array_view((Vec::<i64>::new(), rate.as_slice())).map_err(err)?,
                ])
                .map_err(err)?;
            let probability = outputs["output"].try_extract_tensor::<f32>().map_err(err)?.1.first().copied().unwrap_or(0.0);
            self.state.copy_from_slice(outputs["stateN"].try_extract_tensor::<f32>().map_err(err)?.1);
            out.push(probability);
        }
        Ok(out)
    }
}
