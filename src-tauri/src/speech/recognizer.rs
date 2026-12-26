// Speech to text for the assistant: NVIDIA's Parakeet TDT 0.6b v3 (25
// European languages, German among them) as ONNX, int8. Loaded once and kept,
// so a sentence takes about a second on a laptop without a graphics card
// (measurements in docs/ASSISTANT.md). It finds the language by itself.
//
// Three models in a row: sound → features → encoder frames → a loop that reads
// off one word piece after the other and says how many frames to move on.

use super::{err, session};
use ort::inputs;
use ort::session::Session;
use ort::value::TensorRef;
use std::path::Path;

const HIDDEN: usize = 1_024;
const STATE: usize = 2 * 640;
/// Word pieces per frame at most, so odd sound can't loop forever.
const MAX_PER_FRAME: usize = 10;
/// Less than this is a click, not a word.
const MIN_SAMPLES: usize = 16_000 / 5;

pub struct Recognizer {
    features: Session,
    encoder: Session,
    decoder: Session,
    pieces: Vec<String>,
}

/// "▁Hal 123" per line: the piece and its number.
fn read_pieces(text: &str) -> Vec<String> {
    let mut pieces = Vec::new();
    for line in text.lines() {
        if let Some((piece, number)) = line.rsplit_once(' ') {
            if let Ok(n) = number.trim().parse::<usize>() {
                if pieces.len() <= n {
                    pieces.resize(n + 1, String::new());
                }
                pieces[n] = piece.replace('\u{2581}', " ");
            }
        }
    }
    pieces
}

fn largest(values: &[f32]) -> usize {
    values.iter().enumerate().fold((0, f32::MIN), |best, (i, v)| if *v > best.1 { (i, *v) } else { best }).0
}

/// Pieces to text: control pieces like `<unk>` are left out.
fn join(pieces: &[String], ids: &[usize]) -> String {
    let text: String = ids.iter().filter_map(|i| pieces.get(*i)).filter(|p| !(p.starts_with('<') && p.ends_with('>'))).map(String::as_str).collect();
    text.trim().to_string()
}

impl Recognizer {
    pub fn load(folder: &Path, threads: usize) -> Result<Self, String> {
        let pieces = read_pieces(&std::fs::read_to_string(folder.join("vocab.txt")).map_err(err)?);
        if pieces.len() < 2 {
            return Err("vocab.txt holds no words".into());
        }
        Ok(Self {
            features: session(&folder.join("nemo128.onnx"), 1)?,
            encoder: session(&folder.join("encoder-model.int8.onnx"), threads)?,
            decoder: session(&folder.join("decoder_joint-model.int8.onnx"), 1)?,
            pieces,
        })
    }

    /// 16 kHz mono, -1..1.
    pub fn transcribe(&mut self, samples: &[f32]) -> Result<String, String> {
        if samples.len() < MIN_SAMPLES {
            return Ok(String::new());
        }
        let length = [samples.len() as i64];
        let features = self
            .features
            .run(inputs![
                "waveforms" => TensorRef::from_array_view((vec![1i64, samples.len() as i64], samples)).map_err(err)?,
                "waveforms_lens" => TensorRef::from_array_view((vec![1i64], length.as_slice())).map_err(err)?,
            ])
            .map_err(err)?;
        let (shape, mel) = features["features"].try_extract_tensor::<f32>().map_err(err)?;
        let (_, mel_length) = features["features_lens"].try_extract_tensor::<i64>().map_err(err)?;
        let encoded = self
            .encoder
            .run(inputs![
                "audio_signal" => TensorRef::from_array_view((shape.to_vec(), mel)).map_err(err)?,
                "length" => TensorRef::from_array_view((vec![1i64], mel_length)).map_err(err)?,
            ])
            .map_err(err)?;
        let (shape, frames) = encoded["outputs"].try_extract_tensor::<f32>().map_err(err)?;
        let count = encoded["encoded_lengths"].try_extract_tensor::<i64>().map_err(err)?.1.first().copied().unwrap_or(0);
        let stride = shape.last().copied().unwrap_or(0) as usize;
        if shape.len() != 3 || shape[1] as usize != HIDDEN || frames.len() != HIDDEN * stride {
            return Err("the speech model answered in an unknown shape".into());
        }

        let blank = self.pieces.len() - 1;
        let (mut h, mut c) = (vec![0f32; STATE], vec![0f32; STATE]);
        let mut said: Vec<usize> = Vec::new();
        let (mut at, mut here) = (0usize, 0usize);
        let mut frame = vec![0f32; HIDDEN];
        while at < (count as usize).min(stride) {
            for (i, value) in frame.iter_mut().enumerate() {
                *value = frames[i * stride + at];
            }
            let last = [said.last().copied().unwrap_or(blank) as i32];
            let one = [1i32];
            let outputs = self
                .decoder
                .run(inputs![
                    "encoder_outputs" => TensorRef::from_array_view((vec![1i64, HIDDEN as i64, 1], frame.as_slice())).map_err(err)?,
                    "targets" => TensorRef::from_array_view((vec![1i64, 1], last.as_slice())).map_err(err)?,
                    "target_length" => TensorRef::from_array_view((vec![1i64], one.as_slice())).map_err(err)?,
                    "input_states_1" => TensorRef::from_array_view((vec![2i64, 1, 640], h.as_slice())).map_err(err)?,
                    "input_states_2" => TensorRef::from_array_view((vec![2i64, 1, 640], c.as_slice())).map_err(err)?,
                ])
                .map_err(err)?;
            let scores = outputs["outputs"].try_extract_tensor::<f32>().map_err(err)?.1;
            if scores.len() <= self.pieces.len() {
                return Err("the speech model answered in an unknown shape".into());
            }
            let piece = largest(&scores[..self.pieces.len()]);
            let skip = largest(&scores[self.pieces.len()..]);
            if piece != blank {
                said.push(piece);
                here += 1;
                h.copy_from_slice(outputs["output_states_1"].try_extract_tensor::<f32>().map_err(err)?.1);
                c.copy_from_slice(outputs["output_states_2"].try_extract_tensor::<f32>().map_err(err)?.1);
            }
            let step = if piece == blank || here >= MAX_PER_FRAME { skip.max(1) } else { skip };
            if step > 0 {
                here = 0;
            }
            at += step;
        }
        Ok(join(&self.pieces, &said))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_vocabulary_and_joins_words() {
        let pieces = read_pieces("<unk> 0\n\u{2581}Hal 1\nlo 2\n\u{2581}du 3\n<blk> 4\n");
        assert_eq!(pieces.len(), 5);
        assert_eq!(join(&pieces, &[1, 2, 0, 3]), "Hallo du");
        assert_eq!(join(&pieces, &[]), "");
        assert_eq!(largest(&[0.1, 3.0, -1.0]), 1);
    }
}
