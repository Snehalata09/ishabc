const path = require("path");
const fs = require("fs");

// Ensure upload directory exists
const uploadDir = path.join(__dirname, "..", "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

/**
 * Handle compressed photo upload with GPS metadata
 */
exports.uploadPhoto = (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No photo file provided",
      });
    }

    const { latitude, longitude, address, category, recordId } = req.body;
    const fileUrl = `/uploads/${req.file.filename}`;

    const photoMetadata = {
      url: fileUrl,
      fileName: req.file.filename,
      originalName: req.file.originalname,
      fileSize: req.file.size,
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
      message: "Photo uploaded and merged with GPS successfully",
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
