use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use image::GenericImageView;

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
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif"
    )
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

    // Standardized thumbnail filename based on the content hash and size constraint
    let thumb_filename = format!("{}_{}px.jpg", file_hash, config.max_dimension);
    let target_path = config.output_dir.join(&thumb_filename);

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

    // Load source image and resize preserving aspect ratio
    let img = image::open(src_path)?;
    // JPEG has no alpha channel: flatten to RGB first (RGBA PNGs would fail otherwise).
    let thumb = image::DynamicImage::ImageRgb8(
        img.thumbnail(config.max_dimension, config.max_dimension).to_rgb8(),
    );
    let (w, h) = thumb.dimensions();

    // Save as high-performance JPEG in thumbnail cache
    thumb.save_with_format(&target_path, image::ImageFormat::Jpeg)?;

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
