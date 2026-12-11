const path = require("path");
const fs = require("fs");
const cloudinary = require("cloudinary").v2;

// Ensure upload directory exists
const uploadDir = path.join(__dirname, "..", "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

function isCloudinaryConfigured() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );
}

/**
 * Handle compressed photo upload with GPS metadata (Cloudinary + local fallback)
 */
exports.uploadPhoto = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No photo file provided",
      });
    }

    const { latitude, longitude, address, category, recordId } = req.body;
    let fileUrl = `/uploads/${req.file.filename}`;
    let fileSize = req.file.size;

    if (isCloudinaryConfigured()) {
      cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
      });

      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "krivisha/market_feedback",
        resource_type: "image",
        transformation: [
          { width: 1024, crop: "limit" },
          { quality: "auto:eco", fetch_format: "jpg" },
        ],
      });

      fileUrl = result.secure_url;
      fileSize = result.bytes || fileSize;

      // Remove temporary local file after Cloudinary upload
      fs.unlink(req.file.path, () => {});
    }

    const photoMetadata = {
      url: fileUrl,
      picturePath: fileUrl,
      fileName: req.file.filename,
      originalName: req.file.originalname,
      fileSize,
      sizeKB: Math.round(fileSize / 1024),
      mimeType: req.file.mimetype,
      latitude: latitude ? parseFloat(latitude) : null,
      longitude: longitude ? parseFloat(longitude) : null,
      address: address || "",
      category: category || "general",
      recordId: recordId || "",
      capturedAt: new Date().toISOString(),
    };

    return res.status(200).json({
      success: true,
      message: "Photo uploaded and compressed successfully",
      url: fileUrl,
      picturePath: fileUrl,
      sizeKB: Math.round(fileSize / 1024),
      photo: photoMetadata,
    });
  } catch (error) {
    console.error("Upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
