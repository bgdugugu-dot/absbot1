import AVFoundation
import CoreMedia

/// Decodes the H.264 pictures on the iPhone's video chip and shows each one at once.
@MainActor
final class VideoOutput {
    let layer = AVSampleBufferDisplayLayer()

    private var format: CMVideoFormatDescription?
    private var needsFullPicture = true

    init() {
        layer.videoGravity = .resizeAspect
    }

    func reset() {
        layer.flush()
        needsFullPicture = true
    }

    /// Reads the decoder settings that come before the first picture.
    func configure(_ data: Data) {
        let bytes = [UInt8](data)
        var sets: [[UInt8]] = []
        var at = 5
        for mask in [UInt8(31), 255] {
            guard at < bytes.count else { return }
            let count = Int(bytes[at] & mask)
            at += 1
            for _ in 0..<count {
                guard at + 2 <= bytes.count else { return }
                let length = Int(bytes[at]) << 8 | Int(bytes[at + 1])
                at += 2
                guard length > 0, at + length <= bytes.count else { return }
                sets.append(Array(bytes[at..<at + length]))
                at += length
            }
        }
        guard sets.count >= 2 else { return }
        let joined = sets.flatMap { $0 }
        var made: CMVideoFormatDescription?
        joined.withUnsafeBufferPointer { all in
            guard let base = all.baseAddress else { return }
            var pointers: [UnsafePointer<UInt8>] = []
            var offset = 0
            for set in sets {
                pointers.append(base + offset)
                offset += set.count
            }
            CMVideoFormatDescriptionCreateFromH264ParameterSets(
                allocator: kCFAllocatorDefault, parameterSetCount: sets.count, parameterSetPointers: pointers,
                parameterSetSizes: sets.map(\.count), nalUnitHeaderLength: 4, formatDescriptionOut: &made)
        }
        format = made
        needsFullPicture = true
    }

    /// Returns false when a full picture is needed before anything can be shown.
    func show(_ data: Data, isFull: Bool) -> Bool {
        if layer.status == .failed || layer.requiresFlushToResumeDecoding { reset() }
        if isFull { needsFullPicture = false }
        guard !needsFullPicture, let format, let sample = sample(data, format: format, isFull: isFull) else { return false }
        layer.enqueue(sample)
        return true
    }

    private func sample(_ data: Data, format: CMVideoFormatDescription, isFull: Bool) -> CMSampleBuffer? {
        var block: CMBlockBuffer?
        guard !data.isEmpty, CMBlockBufferCreateWithMemoryBlock(
            allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: data.count, blockAllocator: nil,
            customBlockSource: nil, offsetToData: 0, dataLength: data.count,
            flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block) == noErr, let block else { return nil }
        let copied = data.withUnsafeBytes {
            CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: data.count)
        }
        guard copied == noErr else { return nil }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
                                        decodeTimeStamp: .invalid)
        var size = data.count
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateReady(
            allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: format, sampleCount: 1,
            sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1, sampleSizeArray: &size,
            sampleBufferOut: &sample) == noErr, let sample else { return nil }
        if let list = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true) as? [NSMutableDictionary], let first = list.first {
            first[kCMSampleAttachmentKey_DisplayImmediately] = true
            first[kCMSampleAttachmentKey_NotSync] = !isFull
        }
        return sample
    }
}
