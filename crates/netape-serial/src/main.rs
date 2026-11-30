use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use serialport::{DataBits, FlowControl, Parity, SerialPort, StopBits};
use std::io::{self, BufRead, ErrorKind, Write};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    port: String,
    baud_rate: u32,
    data_bits: u8,
    stop_bits: u8,
    parity: String,
    flow_control: String,
}

fn open(settings: Settings) -> Result<Box<dyn SerialPort>> {
    let port = settings.port.trim();
    if port.is_empty() || settings.baud_rate == 0 {
        bail!("Enter a serial port and a positive baud rate");
    }
    let data_bits = match settings.data_bits {
        5 => DataBits::Five,
        6 => DataBits::Six,
        7 => DataBits::Seven,
        8 => DataBits::Eight,
        _ => bail!("Data bits must be 5, 6, 7 or 8"),
    };
    let stop_bits = match settings.stop_bits {
        1 => StopBits::One,
        2 => StopBits::Two,
        _ => bail!("Stop bits must be 1 or 2"),
    };
    let parity = match settings.parity.as_str() {
        "NONE" => Parity::None,
        "ODD" => Parity::Odd,
        "EVEN" => Parity::Even,
        _ => bail!("Unsupported serial parity"),
    };
    let flow_control = match settings.flow_control.as_str() {
        "NONE" => FlowControl::None,
        "HARDWARE" => FlowControl::Hardware,
        "SOFTWARE" => FlowControl::Software,
        _ => bail!("Unsupported serial flow control"),
    };
    serialport::new(port, settings.baud_rate)
        .data_bits(data_bits)
        .stop_bits(stop_bits)
        .parity(parity)
        .flow_control(flow_control)
        .timeout(Duration::from_millis(50))
        .open()
        .with_context(|| format!("Cannot open serial port {port}"))
}

#[derive(Deserialize)]
struct Request {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

fn handle(port: &mut Option<Box<dyn SerialPort>>, method: &str, params: Value) -> Result<Value> {
    match method {
        "ports" => {
            let mut names: Vec<_> = serialport::available_ports()?
                .into_iter()
                .map(|port| port.port_name)
                .collect();
            names.sort();
            names.dedup();
            Ok(json!(names))
        }
        "connect" => {
            if port.is_some() {
                bail!("A serial port is already open");
            }
            *port = Some(open(serde_json::from_value(params)?)?);
            Ok(Value::Null)
        }
        "read" => {
            let port = port.as_mut().context("Serial port is closed")?;
            let mut bytes = [0; 8192];
            match port.read(&mut bytes) {
                Ok(0) => bail!("Serial port was disconnected"),
                Ok(count) => Ok(json!(STANDARD.encode(&bytes[..count]))),
                Err(error)
                    if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::Interrupted) =>
                {
                    Ok(Value::Null)
                }
                Err(error) => Err(error).context("Cannot read from serial port"),
            }
        }
        "write" => {
            let port = port.as_mut().context("Serial port is closed")?;
            let data = params.as_str().context("Missing serial data")?;
            let bytes = STANDARD.decode(data)?;
            port.write_all(&bytes)
                .context("Cannot write to serial port")?;
            Ok(Value::Null)
        }
        _ => bail!("Unknown serial plugin method"),
    }
}

fn main() -> io::Result<()> {
    let mut port = None;
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Ok(request) = serde_json::from_str::<Request>(&line?) else {
            continue;
        };
        let close = request.method == "close";
        let result = if close {
            drop(port.take());
            Ok(Value::Null)
        } else {
            handle(&mut port, &request.method, request.params)
        };
        let response = match result {
            Ok(value) => json!({"id": request.id, "ok": true, "result": value}),
            Err(error) => json!({"id": request.id, "ok": false, "error": format!("{error:#}")}),
        };
        writeln!(output, "{response}")?;
        output.flush()?;
        if close {
            break;
        }
    }
    Ok(())
}
