use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use image::{DynamicImage, GenericImageView, ImageDecoder, ImageFormat, ImageReader};

#[derive(Debug)]
pub enum ThumbnailError {
    Io(io::Error),
    Image(image::ImageError),
    UnsupportedFormat(String),
}

impl std::fmt::Display for ThumbnailError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ThumbnailError::Io(e) => write!(f, "IO error: {}", e),
            ThumbnailError::Image(e) => write!(f, "Image decode/encode error: {}", e),
            ThumbnailError::UnsupportedFormat(ext) => {
                write!(f, "Unsupported image format: {}", ext)
            }
        }
    }
}

impl std::error::Error for ThumbnailError {}

impl From<io::Error> for ThumbnailError {
    fn from(err: io::Error) -> Self {
        ThumbnailError::Io(err)
    }
}

impl From<image::ImageError> for ThumbnailError {
    fn from(err: image::ImageError) -> Self {
        ThumbnailError::Image(err)
    }
}

/// Configuration for generating thumbnail images.
#[derive(Debug, Clone)]
pub struct ThumbnailConfig {
    pub output_dir: PathBuf,
    pub max_dimension: u32,
}

impl Default for ThumbnailConfig {
    fn default() -> Self {
        Self {
            output_dir: PathBuf::from(".arkiv_thumbs"),
            max_dimension: 256,
        }
    }
}

/// Result of thumbnail processing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThumbnailResult {
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
    pub was_cached: bool,
}

/// Checks if a given path has a supported image extension.
pub fn is_supported_image<P: AsRef<Path>>(path: P) -> bool {
    let path = path.as_ref();
    let ext = match path.extension().and_then(|e| e.to_str()) {
        Some(e) => e.to_ascii_lowercase(),
        None => return false,
    };

    matches!(
        ext.as_str(),
        "png" | "apng" | "jpg" | "jpeg" | "jfif" | "webp" | "bmp" | "gif" | "tif" | "tiff" | "ico"
    )
}

/// Where the small picture of a file is kept. "v2": older ones could be sideways.
pub(crate) fn cache_path(dir: &Path, key: &str, size: u32) -> PathBuf {
    dir.join(format!("{key}_v2_{size}px.jpg"))
}

/// Open a picture and note how it has to be turned (phones store it that way).
/// Goes by what is in the file, not by its name.
fn open_with_turn(path: &Path) -> Result<(DynamicImage, image::metadata::Orientation), ThumbnailError> {
    let mut decoder = ImageReader::open(path)?.with_guessed_format()?.into_decoder()?;
    let turn = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    Ok((DynamicImage::from_decoder(decoder)?, turn))
}

#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn open_upright(path: &Path) -> Result<DynamicImage, ThumbnailError> {
    let (mut img, turn) = open_with_turn(path)?;
    img.apply_orientation(turn);
    Ok(img)
}

/// The picture, the right way up and at most `size` pixels each way. Never enlarged.
pub(crate) fn shrink(path: &Path, size: u32) -> Result<DynamicImage, ThumbnailError> {
    let (img, turn) = open_with_turn(path)?;
    let (w, h) = img.dimensions();
    let mut small = if w > size || h > size { img.thumbnail(size, size) } else { img };
    small.apply_orientation(turn);
    Ok(small)
}

/// Width, height (the right way up) and format, without reading the whole picture.
pub(crate) fn picture_size(path: &Path) -> Option<(u32, u32, ImageFormat)> {
    use image::metadata::Orientation::*;
    let reader = ImageReader::open(path).ok()?.with_guessed_format().ok()?;
    let format = reader.format()?;
    let mut decoder = reader.into_decoder().ok()?;
    let (w, h) = decoder.dimensions();
    Some(match decoder.orientation() {
        Ok(Rotate90 | Rotate270 | Rotate90FlipH | Rotate270FlipH) => (h, w, format),
        _ => (w, h, format),
    })
}

/// JPEG can't be see-through: put clear parts on white, as paper would.
pub(crate) fn on_white(img: &DynamicImage) -> DynamicImage {
    if !img.color().has_alpha() {
        return DynamicImage::ImageRgb8(img.to_rgb8());
    }
    let rgba = img.to_rgba8();
    DynamicImage::ImageRgb8(image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let mix = |c: u8| ((u16::from(c) * u16::from(a) + 255 * (255 - u16::from(a))) / 255) as u8;
        image::Rgb([mix(r), mix(g), mix(b)])
    }))
}

pub(crate) fn jpeg(img: &DynamicImage) -> Result<Vec<u8>, ThumbnailError> {
    let mut bytes = Vec::new();
    on_white(img).write_to(&mut io::Cursor::new(&mut bytes), ImageFormat::Jpeg)?;
    Ok(bytes)
}

/// Write in one step, so a half-written picture is never read.
pub(crate) fn keep(bytes: &[u8], target: &Path) -> io::Result<()> {
    let tmp = target.with_extension(format!("{:08x}.tmp", rand::random::<u32>()));
    let done = fs::write(&tmp, bytes).and_then(|_| fs::rename(&tmp, target));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
        // Someone else may have just made the same one.
        if target.exists() {
            return Ok(());
        }
    }
    done
}

/// Generates a thumbnail for the specified image file.
/// If a thumbnail with the given hash and dimension already exists in `output_dir`,
/// the existing file is returned immediately without re-rendering.
pub fn generate_thumbnail<P: AsRef<Path>>(
    image_path: P,
    file_hash: &str,
    config: &ThumbnailConfig,
) -> Result<ThumbnailResult, ThumbnailError> {
    let src_path = image_path.as_ref();

    if !is_supported_image(src_path) {
        let ext = src_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("unknown")
            .to_string();
        return Err(ThumbnailError::UnsupportedFormat(ext));
    }

    fs::create_dir_all(&config.output_dir)?;

    let target_path = cache_path(&config.output_dir, file_hash, config.max_dimension);

    // Fast-path: return cached thumbnail if already present on disk
    if target_path.exists() {
        if let Ok(existing_img) = image::open(&target_path) {
            let (w, h) = existing_img.dimensions();
            return Ok(ThumbnailResult {
                path: target_path,
                width: w,
                height: h,
                was_cached: true,
            });
        }
    }

    let thumb = shrink(src_path, config.max_dimension)?;
    let (w, h) = thumb.dimensions();
    keep(&jpeg(&thumb)?, &target_path)?;

    Ok(ThumbnailResult {
        path: target_path,
        width: w,
        height: h,
        was_cached: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};
    use tempfile::tempdir;

    #[test]
    fn test_is_supported_image() {
        assert!(is_supported_image("photo.jpg"));
        assert!(is_supported_image("photo.JPEG"));
        assert!(is_supported_image("icon.png"));
        assert!(is_supported_image("art.webp"));
        assert!(!is_supported_image("document.pdf"));
        assert!(!is_supported_image("data.json"));
    }

    #[test]
    fn test_generate_thumbnail_and_caching() {
        let temp_dir = tempdir().unwrap();
        let src_path = temp_dir.path().join("source.png");

        // Create a synthetic 600x400 image
        let mut img = RgbImage::new(600, 400);
        for pixel in img.pixels_mut() {
            *pixel = Rgb([50, 120, 200]);
        }
        img.save(&src_path).unwrap();

        let thumb_dir = temp_dir.path().join("thumbs");
        let config = ThumbnailConfig {
            output_dir: thumb_dir,
            max_dimension: 150,
        };

        let fake_hash = "abcdef1234567890";

        // First generation: must be freshly generated (was_cached: false)
        let res1 = generate_thumbnail(&src_path, fake_hash, &config).expect("Generation failed");
        assert!(!res1.was_cached);
        assert!(res1.path.exists());
        assert!(res1.width <= 150);
        assert!(res1.height <= 150);

        // Second generation with same hash: must hit cache (was_cached: true)
        let res2 = generate_thumbnail(&src_path, fake_hash, &config).expect("Cache retrieval failed");
        assert!(res2.was_cached, "Second generation must be retrieved from cache");
        assert_eq!(res1.path, res2.path);
        assert_eq!(res1.width, res2.width);
        assert_eq!(res1.height, res2.height);
    }
}
