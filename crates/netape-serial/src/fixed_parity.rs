#[derive(Clone, Copy)]
pub enum Mode {
    Mark,
    Space,
}

#[cfg(windows)]
pub fn configure(port: &serialport::COMPort, mode: Option<Mode>) -> anyhow::Result<()> {
    use std::{io, mem, os::windows::io::AsRawHandle};
    use windows_sys::Win32::Devices::Communication::{
        GetCommState, SetCommState, DCB, MARKPARITY, SPACEPARITY,
    };

    let Some(mode) = mode else { return Ok(()) };
    let handle = port.as_raw_handle() as isize;
    // The DCB contains only integer fields. Win32 expects its size before GetCommState.
    let mut state: DCB = unsafe { mem::zeroed() };
    state.DCBlength = mem::size_of::<DCB>() as u32;
    if unsafe { GetCommState(handle, &mut state) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    let parity = match mode {
        Mode::Mark => MARKPARITY,
        Mode::Space => SPACEPARITY,
    };
    const PARITY_ENABLED: u32 = 1 << 1; // DCB.fParity
    state.Parity = parity;
    state._bitfield |= PARITY_ENABLED;
    if unsafe { SetCommState(handle, &state) } == 0
        || unsafe { GetCommState(handle, &mut state) } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    anyhow::ensure!(
        state.Parity == parity && state._bitfield & PARITY_ENABLED != 0,
        "The serial driver did not apply the requested parity"
    );
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn configure(port: &serialport::TTYPort, mode: Option<Mode>) -> anyhow::Result<()> {
    use std::{io, mem, os::fd::AsRawFd};

    let fd = port.as_raw_fd();
    // Use termios2, like serialport, to retain the exact programmed baud rate.
    let mut state: libc::termios2 = unsafe { mem::zeroed() };
    if unsafe { libc::ioctl(fd, libc::TCGETS2, &mut state) } == -1 {
        return Err(io::Error::last_os_error().into());
    }
    if let Some(mode) = mode {
        state.c_cflag |= libc::PARENB | libc::CMSPAR;
        match mode {
            Mode::Mark => state.c_cflag |= libc::PARODD,
            Mode::Space => state.c_cflag &= !libc::PARODD,
        }
        state.c_iflag = (state.c_iflag | libc::INPCK) & !libc::IGNPAR;
    } else if state.c_cflag & libc::CMSPAR != 0 {
        // Other software may have left stick parity enabled on this port.
        state.c_cflag &= !libc::CMSPAR;
    } else {
        return Ok(());
    }
    let mask = libc::PARENB | libc::CMSPAR | libc::PARODD;
    let expected = state.c_cflag & mask;
    if unsafe { libc::ioctl(fd, libc::TCSETS2, &state) } == -1
        || unsafe { libc::ioctl(fd, libc::TCGETS2, &mut state) } == -1
    {
        return Err(io::Error::last_os_error().into());
    }
    anyhow::ensure!(
        state.c_cflag & mask == expected,
        "The serial driver did not apply the requested parity"
    );
    Ok(())
}
