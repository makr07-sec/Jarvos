// The way back from the browser: HelveticLabs sends the user to an address on
// this computer (RFC 8252), where JarvOS waits for a moment with a free port.
// The only thing taken from there is a one-time code with our own `state` on
// it, and the code is worthless without the verifier that never left JarvOS.

use crate::lang::tr;
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

const PATH: &str = "/callback";
const MAX_REQUEST: usize = 16 * 1024;
/// Browsers open spare connections that never send anything.
const PATIENCE: Duration = Duration::from_millis(1500);

pub struct Callback {
    listener: TcpListener,
    pub address: String,
}

#[derive(Debug, PartialEq, Eq)]
enum Visit {
    Code(String),
    Refused,
    /// Not ours: another path, a wrong `state`, a spare connection.
    Other,
}

impl Callback {
    pub fn open() -> std::io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let address = format!("http://127.0.0.1:{}{PATH}", listener.local_addr()?.port());
        Ok(Self { listener, address })
    }

    /// The code, once the user pressed "Allow". `given_up` is asked in between.
    pub fn wait(self, state: &str, time: Duration, given_up: impl Fn() -> bool) -> Result<String, String> {
        let end = Instant::now() + time;
        while Instant::now() < end {
            if given_up() {
                return Err(tr("Connecting was cancelled.", "Das Verbinden wurde abgebrochen.").into());
            }
            match self.listener.accept() {
                Ok((stream, _)) => match serve(stream, state) {
                    Visit::Code(code) => return Ok(code),
                    Visit::Refused => return Err(tr("You didn't allow the connection.", "Du hast die Verbindung nicht erlaubt.").into()),
                    Visit::Other => {}
                },
                Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => std::thread::sleep(Duration::from_millis(300)),
            }
        }
        Err(tr("Nobody pressed “Allow” in the browser. Try again.", "Im Browser hat niemand „Erlauben“ gedrückt. Versuch es nochmals.").into())
    }
}

fn serve(mut stream: TcpStream, state: &str) -> Visit {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(PATIENCE));
    let _ = stream.set_write_timeout(Some(PATIENCE));
    let Some(target) = request_target(&mut stream) else { return Visit::Other };
    let visit = read_visit(&target, state);
    let _ = stream.write_all(page(&visit).as_bytes());
    let _ = stream.flush();
    visit
}

/// "/callback?code=..." from "GET /callback?code=... HTTP/1.1". The whole head is
/// read, or closing the connection would cut off the answer.
fn request_target(stream: &mut TcpStream) -> Option<String> {
    let (mut head, mut part) = (Vec::new(), [0u8; 2048]);
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = stream.read(&mut part).ok().filter(|n| *n > 0)?;
        head.extend_from_slice(&part[..n]);
        if head.len() > MAX_REQUEST {
            return None;
        }
    }
    let head = String::from_utf8_lossy(&head);
    let mut words = head.lines().next()?.split(' ');
    (words.next() == Some("GET")).then(|| words.next().map(String::from)).flatten()
}

fn read_visit(target: &str, state: &str) -> Visit {
    let Ok(url) = reqwest::Url::parse(&format!("http://127.0.0.1{target}")) else { return Visit::Other };
    let value = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if url.path() != PATH || value("state").as_deref() != Some(state) {
        return Visit::Other;
    }
    match value("code") {
        Some(code) if !code.is_empty() => Visit::Code(code),
        _ => Visit::Refused,
    }
}

fn page(visit: &Visit) -> String {
    let (status, text) = match visit {
        Visit::Code(_) => ("200 OK", tr("Done here. JarvOS has the rest; you can close this page.", "Hier bist du fertig. Den Rest macht JarvOS, du kannst diese Seite schliessen.")),
        Visit::Refused => ("200 OK", tr("Nothing was connected. You can close this page.", "Es wurde nichts verbunden. Du kannst diese Seite schliessen.")),
        Visit::Other => ("404 Not Found", tr("There is nothing here.", "Hier ist nichts.")),
    };
    let lang = tr("en", "de");
    let body = format!(
        "<!doctype html><html lang=\"{lang}\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>JarvOS</title>\
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#07131a;color:#d8f3ff;font:18px/1.5 system-ui,sans-serif}}\
main{{max-width:26rem;padding:2rem;text-align:center}}h1{{font-size:1.6rem;margin:0 0 .5rem}}p{{margin:0}}</style>\
<main><h1>JarvOS</h1><p>{text}</p></main></html>"
    );
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\
Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn visit(address: &str, target: &str) -> String {
        let port = address.split(':').nth(2).unwrap().split('/').next().unwrap();
        let mut stream = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
        write!(stream, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer
    }

    #[test]
    fn takes_only_the_code_with_our_state() {
        assert_eq!(read_visit("/callback?code=abc&state=s1", "s1"), Visit::Code("abc".into()));
        assert_eq!(read_visit("/callback?error=access_denied&state=s1", "s1"), Visit::Refused);
        for other in ["/callback?code=abc&state=s2", "/callback?code=abc", "/other?code=abc&state=s1", "/favicon.ico", "//"] {
            assert_eq!(read_visit(other, "s1"), Visit::Other, "{other}");
        }
    }

    #[test]
    fn waits_through_other_visits() {
        let callback = Callback::open().unwrap();
        let address = callback.address.clone();
        assert!(address.starts_with("http://127.0.0.1:") && address.ends_with("/callback"));
        let waiting = std::thread::spawn(move || callback.wait("s1", Duration::from_secs(20), || false));
        // A spare connection, a stranger with a guessed state, then the real one.
        let port = address.split(':').nth(2).unwrap().split('/').next().unwrap().to_string();
        let spare = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
        assert!(visit(&address, "/callback?code=evil&state=guess").starts_with("HTTP/1.1 404"));
        let page = visit(&address, "/callback?code=good&state=s1");
        assert!(page.starts_with("HTTP/1.1 200") && page.contains("JarvOS") && !page.contains("good"));
        drop(spare);
        assert_eq!(waiting.join().unwrap(), Ok("good".into()));
    }

    #[test]
    fn stops_waiting() {
        assert!(Callback::open().unwrap().wait("s", Duration::from_secs(20), || true).unwrap_err().contains("cancelled"));
        assert!(Callback::open().unwrap().wait("s", Duration::ZERO, || false).unwrap_err().contains("Nobody"));
    }
}
