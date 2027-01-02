//! What the tray asks the agent, on 127.0.0.1, with a token made when the tray starts and never stored.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::Value;

#[derive(Clone)]
pub struct Api {
    pub port: u16,
    pub token: String,
}

impl Api {
    /// `Err(None)`: nobody answered. `Err(Some)`: what the agent says is wrong.
    pub fn ask(
        &self,
        method: &str,
        route: &str,
        body: Option<&Value>,
        limit: Duration,
    ) -> Result<Value, Option<String>> {
        let (status, body) = self.talk(method, route, body, limit).ok_or(None)?;
        let answer: Option<Value> = serde_json::from_slice(&body).ok();
        match answer {
            Some(answer) if status == 200 => Ok(answer),
            answer => Err(answer.and_then(|answer| Some(answer.get("message")?.as_str()?.to_string()))),
        }
    }

    /// HTTP/1.0: one request for each connection, and the answer ends when it closes.
    fn talk(&self, method: &str, route: &str, body: Option<&Value>, limit: Duration) -> Option<(u16, Vec<u8>)> {
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, self.port));
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(5)).ok()?;
        stream.set_read_timeout(Some(limit)).ok()?;
        stream.set_write_timeout(Some(limit)).ok()?;
        let body = body.map(Value::to_string).unwrap_or_default();
        let request = format!(
            "{method} {route} HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nX-VideoCat-Tray-Token: {}\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            self.port,
            self.token,
            body.len()
        );
        stream.write_all(request.as_bytes()).ok()?;
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer).ok()?;
        let end = answer.windows(4).position(|bytes| bytes == b"\r\n\r\n")?;
        let head = std::str::from_utf8(&answer[..end]).ok()?;
        let status = head.split(' ').nth(1)?.parse().ok()?;
        Some((status, answer.split_off(end + 4)))
    }
}
