import SwiftUI
import UIKit
import PhotosUI
import Vision
import PDFKit
import UniformTypeIdentifiers
import CoreTransferable
import ImageIO

private struct LocalPhotoPayload: Transferable {
    let data: Data

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { received in
            let attributes = try FileManager.default.attributesOfItem(atPath: received.file.path)
            let fileSize = (attributes[.size] as? NSNumber)?.int64Value ?? 0
            guard fileSize > 0, fileSize <= Int64(LocalMediaAnalyzer.maximumPhotoBytes) else {
                throw LocalMediaError.fileTooLarge
            }
            return LocalPhotoPayload(
                data: try Data(contentsOf: received.file, options: .mappedIfSafe)
            )
        }
    }
}

private enum LocalMediaAnalyzer {
    static let maximumPhotoBytes = 20 * 1024 * 1024
    static let maximumPhotoDimension = 3072
    static let maximumPDFBytes = 20 * 1024 * 1024
    static let maximumPDFPages = 100
    static let maximumOCRPages = 25
    static let maximumExtractedCharacters = 100_000

    static func analyzeImage(_ data: Data) throws -> String {
        guard !data.isEmpty, data.count <= maximumPhotoBytes else {
            throw LocalMediaError.fileTooLarge
        }

        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
            throw LocalMediaError.unavailablePhoto
        }
        let thumbnailOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maximumPhotoDimension
        ]
        guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(
            source, 0, thumbnailOptions as CFDictionary
        ) else {
            throw LocalMediaError.unavailablePhoto
        }

        let textRequest = VNRecognizeTextRequest()
        textRequest.recognitionLevel = .accurate
        textRequest.usesLanguageCorrection = true

        let classificationRequest = VNClassifyImageRequest()
        let handler = VNImageRequestHandler(cgImage: thumbnail, options: [:])
        try handler.perform([textRequest, classificationRequest])

        let recognizedText = (textRequest.results ?? [])
            .compactMap { $0.topCandidates(1).first?.string }
            .joined(separator: "\n")
        let classifications = (classificationRequest.results ?? [])
            .prefix(5)
            .map { observation in
                "\(observation.identifier) (\(Int((observation.confidence * 100).rounded()))%)"
            }

        var report = ["Photo analysis — processed on this iPhone."]
        if !classifications.isEmpty {
            report.append("Likely contents:\n" + classifications.joined(separator: "\n"))
        } else {
            report.append("No image classifications were returned.")
        }
        if recognizedText.isEmpty {
            report.append("No readable text was detected.")
        } else {
            report.append("Recognized text:\n" + String(recognizedText.prefix(maximumExtractedCharacters)))
        }
        return report.joined(separator: "\n\n")
    }

    static func extractPDF(_ data: Data) throws -> String {
        guard !data.isEmpty, data.count <= maximumPDFBytes else {
            throw LocalMediaError.fileTooLarge
        }
        guard let document = PDFDocument(data: data), !document.isLocked,
              document.pageCount > 0, document.pageCount <= maximumPDFPages else {
            throw LocalMediaError.invalidPDF
        }

        var sections: [String] = []
        var characterCount = 0
        var ocrPageCount = 0
        var skippedScannedPages = false
        for index in 0..<document.pageCount {
            guard let page = document.page(at: index) else { continue }
            let embeddedText = page.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let pageText: String
            if !embeddedText.isEmpty {
                pageText = embeddedText
            } else {
                guard ocrPageCount < maximumOCRPages else {
                    skippedScannedPages = true
                    continue
                }
                guard let cgImage = page.thumbnail(
                    of: CGSize(width: 1600, height: 1600),
                    for: .mediaBox
                ).cgImage else { continue }
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.usesLanguageCorrection = true
                try VNImageRequestHandler(cgImage: cgImage, options: [:]).perform([request])
                pageText = (request.results ?? [])
                    .compactMap { $0.topCandidates(1).first?.string }
                    .joined(separator: "\n")
                ocrPageCount += 1
            }
            guard !pageText.isEmpty else { continue }
            let remaining = maximumExtractedCharacters - characterCount
            if remaining <= 0 { break }
            let boundedText = String(pageText.prefix(remaining))
            let source = embeddedText.isEmpty ? "Scanned page \(index + 1) — OCR processed on this iPhone" : "Page \(index + 1)"
            sections.append(source + "\n" + boundedText)
            characterCount += boundedText.count
            if characterCount >= maximumExtractedCharacters { break }
        }

        guard characterCount > 0 else { throw LocalMediaError.noPDFText }
        if skippedScannedPages {
            sections.append("Note: the local scanned-page OCR limit of \(maximumOCRPages) pages was reached; remaining scanned pages were not processed.")
        }
        return "PDF text — extracted with PDFKit and on-device Vision. The document was not uploaded.\n\n" +
            sections.joined(separator: "\n\n")
    }
}

private enum LocalMediaError: LocalizedError {
    case fileTooLarge
    case invalidPDF
    case noPDFText
    case unavailablePhoto
    case accessDenied

    var errorDescription: String? {
        switch self {
        case .fileTooLarge:
            return "The selected file exceeds the 20 MB local processing limit."
        case .invalidPDF:
            return "This PDF is invalid, password-protected, empty, or exceeds the 100-page limit."
        case .noPDFText:
            return "No readable embedded text or scanned-page text was found within the local OCR limit."
        case .unavailablePhoto:
            return "The selected photo could not be loaded."
        case .accessDenied:
            return "Project Freedom could not access the selected document."
        }
    }
}

struct LocalMediaView: View {
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var isImportingPDF = false
    @State private var isWorking = false
    @State private var statusMessage = "Choose a photo or PDF. Processing stays on this iPhone."
    @State private var report = ""

    var body: some View {
        List {
            Section {
                PhotosPicker(selection: $selectedPhoto, matching: .images) {
                    Label("Analyze a photo", systemImage: "photo")
                }
                .disabled(isWorking)

                Button {
                    isImportingPDF = true
                } label: {
                    Label("Extract text from a PDF", systemImage: "doc.text")
                }
                .disabled(isWorking)
            } header: {
                Text("On-device import")
            } footer: {
                Text("Photos use Apple Vision for image classification and text recognition. PDFs use PDFKit for embedded text extraction. Files are processed locally and are never uploaded or sent to an AI provider.")
            }

            if isWorking {
                Section { ProgressView("Processing locally…") }
            }

            Section("Status") {
                Text(statusMessage)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }

            if !report.isEmpty {
                Section("Local result") {
                    Text(report)
                        .font(.callout)
                        .textSelection(.enabled)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("Photos & PDFs")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: selectedPhoto) { _, item in
            guard let item else { return }
            Task { await analyzePhoto(item) }
        }
        .fileImporter(
            isPresented: $isImportingPDF,
            allowedContentTypes: [.pdf]
        ) { result in
            switch result {
            case .success(let url):
                Task { await extractPDF(from: url) }
            case .failure:
                statusMessage = "PDF selection was cancelled or could not be opened."
            }
        }
    }

    @MainActor
    private func analyzePhoto(_ item: PhotosPickerItem) async {
        isWorking = true
        report = ""
        statusMessage = "Loading the selected photo…"
        defer {
            isWorking = false
            selectedPhoto = nil
        }

        do {
            guard let payload = try await item.loadTransferable(type: LocalPhotoPayload.self) else {
                throw LocalMediaError.unavailablePhoto
            }
            let result = try await Task.detached(priority: .utility) {
                try LocalMediaAnalyzer.analyzeImage(payload.data)
            }.value
            report = result
            statusMessage = "Photo analysis completed locally. No photo data was uploaded."
        } catch {
            statusMessage = error.localizedDescription
        }
    }

    @MainActor
    private func extractPDF(from url: URL) async {
        guard url.startAccessingSecurityScopedResource() else {
            statusMessage = LocalMediaError.accessDenied.localizedDescription
            return
        }
        defer { url.stopAccessingSecurityScopedResource() }

        isWorking = true
        report = ""
        statusMessage = "Reading the selected PDF locally…"
        defer { isWorking = false }

        do {
            let result = try await Task.detached(priority: .utility) {
                let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
                let fileSize = (attributes[.size] as? NSNumber)?.int64Value ?? 0
                guard fileSize > 0, fileSize <= Int64(LocalMediaAnalyzer.maximumPDFBytes) else {
                    throw LocalMediaError.fileTooLarge
                }
                let data = try Data(contentsOf: url, options: .mappedIfSafe)
                return try LocalMediaAnalyzer.extractPDF(data)
            }.value
            report = result
            statusMessage = "PDF text extraction completed locally. No document data was uploaded."
        } catch {
            statusMessage = error.localizedDescription
        }
    }
}
