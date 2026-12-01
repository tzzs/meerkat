//! The source ladder as a pure table; everything Win32-shaped stays in `sources`.

use std::path::Path;

use super::IconStatus;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Resources {
    Count(u32),
    Denied,
    Unknown,
}

/// A path proven to carry at least one icon resource. `prove` is the only constructor, so the
/// glyph-producing sources cannot be reached for an unproven file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ResourceBacked<'a>(&'a Path);

impl<'a> ResourceBacked<'a> {
    fn prove(path: &'a Path) -> Self {
        Self(path)
    }

    pub(super) fn path(self) -> &'a Path {
        self.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ShellTarget<'a> {
    AppsFolder(&'a str),
    File(ResourceBacked<'a>),
}

/// One rung of the ladder. A window handle is borrowed from the target process and rendered
/// without ever being destroyed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum IconSource<'a> {
    ShellImage(ShellTarget<'a>),
    IconResource(&'a Path),
    ShellFileInfo(ResourceBacked<'a>),
    Window(isize),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct SourcePlan<'a> {
    pub sources: Vec<IconSource<'a>>,
    pub exhausted: IconStatus,
}

/// A package stamp skips the resource probe: zero resources is legitimate for a Store app.
pub(super) fn plan_package<'a>(exe: &'a Path, aumid: &'a str, window: Option<isize>) -> SourcePlan<'a> {
    let mut sources = vec![
        IconSource::ShellImage(ShellTarget::AppsFolder(aumid)),
        IconSource::IconResource(exe),
    ];
    add_window(&mut sources, window);
    SourcePlan {
        sources,
        exhausted: IconStatus::Unsupported,
    }
}

pub(super) fn plan_file<'a>(exe: &'a Path, resources: Resources, window: Option<isize>) -> SourcePlan<'a> {
    let (mut sources, exhausted) = match resources {
        Resources::Count(0) => (Vec::new(), IconStatus::NoIconResource),
        Resources::Count(_) => {
            let proven = ResourceBacked::prove(exe);
            (
                vec![
                    IconSource::ShellImage(ShellTarget::File(proven)),
                    IconSource::IconResource(exe),
                    IconSource::ShellFileInfo(proven),
                ],
                IconStatus::Unsupported,
            )
        }
        Resources::Denied => (Vec::new(), IconStatus::PermissionDenied),
        Resources::Unknown => (Vec::new(), IconStatus::Unsupported),
    };
    add_window(&mut sources, window);
    SourcePlan { sources, exhausted }
}

fn add_window(sources: &mut Vec<IconSource<'_>>, window: Option<isize>) {
    if let Some(hwnd) = window {
        sources.push(IconSource::Window(hwnd));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path() -> &'static Path {
        Path::new("c:\\apps\\example.exe")
    }

    #[test]
    fn a_packaged_app_asks_its_package_first_and_never_consults_resources() {
        let planned = plan_package(path(), "Package!App", Some(7));
        assert_eq!(planned.sources.len(), 3);
        assert_eq!(
            planned.sources[0],
            IconSource::ShellImage(ShellTarget::AppsFolder("Package!App"))
        );
        assert_eq!(planned.sources[1], IconSource::IconResource(path()));
        assert_eq!(planned.sources[2], IconSource::Window(7));
        assert_eq!(planned.exhausted, IconStatus::Unsupported);
    }

    #[test]
    fn zero_resources_offers_only_a_window_and_says_there_is_no_icon() {
        let planned = plan_file(path(), Resources::Count(0), Some(7));
        assert_eq!(planned.sources, vec![IconSource::Window(7)]);
        assert_eq!(planned.exhausted, IconStatus::NoIconResource);

        let quiet = plan_file(path(), Resources::Count(0), None);
        assert!(quiet.sources.is_empty());
        assert_eq!(quiet.exhausted, IconStatus::NoIconResource);
    }

    #[test]
    fn resources_order_shell_image_extract_and_file_info_before_the_window() {
        let planned = plan_file(path(), Resources::Count(2), Some(7));
        let proven = ResourceBacked::prove(path());
        assert_eq!(
            planned.sources,
            vec![
                IconSource::ShellImage(ShellTarget::File(proven)),
                IconSource::IconResource(path()),
                IconSource::ShellFileInfo(proven),
                IconSource::Window(7),
            ]
        );
        assert_eq!(planned.exhausted, IconStatus::Unsupported);
    }

    #[test]
    fn denied_and_unknown_resources_keep_their_own_typed_status() {
        let denied = plan_file(path(), Resources::Denied, Some(7));
        assert_eq!(denied.sources, vec![IconSource::Window(7)]);
        assert_eq!(denied.exhausted, IconStatus::PermissionDenied);

        let unknown = plan_file(path(), Resources::Unknown, None);
        assert!(unknown.sources.is_empty());
        assert_eq!(unknown.exhausted, IconStatus::Unsupported);
    }

    #[test]
    fn a_window_is_listed_only_when_one_was_offered() {
        for resources in [Resources::Count(0), Resources::Count(3), Resources::Denied, Resources::Unknown] {
            let planned = plan_file(path(), resources, None);
            assert!(!planned.sources.iter().any(|source| matches!(source, IconSource::Window(_))));
        }
    }
}
