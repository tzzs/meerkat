use super::*;

#[test]
fn no_script_alternate_route_or_new_profile() {
    let p = &PROFILES[0];
    let path = Path::new(r"C:\Program Files\Microsoft OneDrive\OneDrive.exe");
    assert!(matches_profile(
        p,
        path,
        r#""C:\Program Files\Microsoft OneDrive\OneDrive.exe" /background"#
    ));
    for cmd in [
        r#"powershell -File x"#,
        r#""C:\Users\foo\OneDrive.exe" /background"#,
        r#""C:\Program Files\Microsoft OneDrive\OneDrive.exe" /background extra"#,
    ] {
        assert!(!matches_profile(p, path, cmd));
    }
    assert!(command(&[0, 0, 97, 0, 0, 0]).is_err());
    assert!(command(&[97, 0]).is_err());
    assert!(command(&[97, 0, 0, 0, 0]).is_err());
}

#[test]
fn strict_approval_records_only() {
    for bytes in [
        &[][..],
        &[2],
        &[0; 12],
        &[3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        &[2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
        &[7; 12],
    ] {
        assert!(state(bytes).is_err());
    }
    assert_eq!(state(&[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Ok(true));
    assert_eq!(state(&[3, 0, 0, 0, 99, 0, 0, 0, 0, 0, 0, 0]), Ok(false));
}

#[test]
fn bounded_protocol_has_no_free_form_fields() {
    let req = Request {
        target: Target {
            index: 1,
            wow32: true,
        },
        desired: false,
        revision: [55; 32],
    };
    assert_eq!(Request::decode(&req.encode()), Ok(req.clone()));
    assert!(req.target.approval_path().ends_with("Run32"));
    for offset in 0..4 {
        let mut bytes = req.encode();
        bytes[offset] = 255;
        assert!(Request::decode(&bytes).is_err());
    }
    assert!(Request::decode(&req.encode()[1..]).is_err());
    assert!(Request::decode(&[0; PACKET + 1]).is_err());
}
