#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreImage/CoreImage.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <VideoToolbox/VideoToolbox.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned int)width height:(unsigned int)height refreshRate:(double)refreshRate;
@end

@interface CGVirtualDisplaySettings : NSObject
@property (nonatomic) unsigned int hiDPI;
@property (retain, nonatomic) NSArray<CGVirtualDisplayMode *> *modes;
@end

@interface CGVirtualDisplayDescriptor : NSObject
@property (retain, nonatomic) dispatch_queue_t queue;
@property (retain, nonatomic) NSString *name;
@property (nonatomic) unsigned int maxPixelsWide;
@property (nonatomic) unsigned int maxPixelsHigh;
@property (nonatomic) CGSize sizeInMillimeters;
@property (nonatomic) uint32_t productID;
@property (nonatomic) uint32_t vendorID;
@property (nonatomic) uint32_t serialNum;
@property (nonatomic) CGPoint redPrimary;
@property (nonatomic) CGPoint greenPrimary;
@property (nonatomic) CGPoint bluePrimary;
@property (nonatomic) CGPoint whitePoint;
@end

@interface CGVirtualDisplay : NSObject
@property (readonly, nonatomic) CGDirectDisplayID displayID;
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@end

typedef void (*KVMFlowFrameCallback)(
    const uint8_t *jpeg_bytes,
    size_t len,
    uint32_t width,
    uint32_t height,
    void *ctx
);

typedef void (*KVMFlowH264Callback)(
    const uint8_t *annexb_bytes,
    size_t len,
    uint32_t width,
    uint32_t height,
    bool is_keyframe,
    uint64_t pts_ms,
    void *ctx
);

@interface KVMFlowStreamDelegate : NSObject <SCStreamOutput, SCStreamDelegate> {
@public
    atomic_bool _forceKeyframeNext;
}
@property (nonatomic, assign) KVMFlowFrameCallback callback;
@property (nonatomic, assign) KVMFlowH264Callback h264Callback;
@property (nonatomic, assign) void *callbackCtx;
@property (nonatomic, assign) double jpegQuality;
@property (nonatomic, assign) uint32_t h264BitrateKbps;
@property (nonatomic, assign) uint32_t targetFps;
@property (nonatomic, assign) atomic_bool *stoppedFlag;
@property (nonatomic, strong) CIContext *ciContext;
@property (nonatomic, assign) CFTimeInterval lastEmittedAt;
@property (nonatomic, assign) VTCompressionSessionRef vtSession;
@property (nonatomic, assign) uint32_t vtWidth;
@property (nonatomic, assign) uint32_t vtHeight;
@property (nonatomic, assign) uint64_t vtFrameIndex;
@end

static void append_annexb_start_code(NSMutableData *dst) {
    static const uint8_t startCode[4] = {0x00, 0x00, 0x00, 0x01};
    [dst appendBytes:startCode length:4];
}

static void kvmflow_vt_output_callback(
    void *outputCallbackRefCon,
    void *sourceFrameRefCon,
    OSStatus status,
    VTEncodeInfoFlags infoFlags,
    CMSampleBufferRef sampleBuffer
) {
    (void)sourceFrameRefCon;
    (void)infoFlags;
    if (status != noErr || !sampleBuffer || !CMSampleBufferDataIsReady(sampleBuffer)) {
        return;
    }

    KVMFlowStreamDelegate *delegate = (__bridge KVMFlowStreamDelegate *)outputCallbackRefCon;
    if (!delegate || !delegate.h264Callback) {
        return;
    }
    if (delegate.stoppedFlag && atomic_load(delegate.stoppedFlag)) {
        return;
    }

    bool isKeyframe = false;
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    if (attachments && CFArrayGetCount(attachments) > 0) {
        CFDictionaryRef dict = CFArrayGetValueAtIndex(attachments, 0);
        if (dict) {
            CFBooleanRef notSync = CFDictionaryGetValue(dict, kCMSampleAttachmentKey_NotSync);
            isKeyframe = (notSync == NULL) || !CFBooleanGetValue(notSync);
        }
    } else {
        isKeyframe = true;
    }

    CMBlockBufferRef blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer);
    if (!blockBuffer) {
        return;
    }
    size_t totalLength = 0;
    char *dataPointer = NULL;
    if (CMBlockBufferGetDataPointer(blockBuffer, 0, NULL, &totalLength, &dataPointer) != kCMBlockBufferNoErr
        || !dataPointer || totalLength < 4) {
        return;
    }

    @autoreleasepool {
        NSMutableData *annexB = [[NSMutableData alloc] initWithCapacity:totalLength + 128];

        if (isKeyframe) {
            CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sampleBuffer);
            if (format) {
                size_t paramCount = 0;
                int nalUnitHeaderLen = 0;
                if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                        format, 0, NULL, NULL, &paramCount, &nalUnitHeaderLen) == noErr) {
                    for (size_t idx = 0; idx < paramCount; idx++) {
                        const uint8_t *ps = NULL;
                        size_t psLen = 0;
                        if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                                format, idx, &ps, &psLen, NULL, NULL) == noErr && ps && psLen > 0) {
                            append_annexb_start_code(annexB);
                            [annexB appendBytes:ps length:psLen];
                        }
                    }
                }
            }
        }

        size_t offset = 0;
        while (offset + 4 <= totalLength) {
            uint32_t naluLen =
                ((uint32_t)(uint8_t)dataPointer[offset] << 24) |
                ((uint32_t)(uint8_t)dataPointer[offset + 1] << 16) |
                ((uint32_t)(uint8_t)dataPointer[offset + 2] << 8) |
                (uint32_t)(uint8_t)dataPointer[offset + 3];
            offset += 4;
            if (naluLen == 0 || offset + naluLen > totalLength) {
                break;
            }
            append_annexb_start_code(annexB);
            [annexB appendBytes:(const uint8_t *)dataPointer + offset length:naluLen];
            offset += naluLen;
        }

        if (annexB.length > 0) {
            CMTime pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer);
            uint64_t ptsMs = CMTIME_IS_VALID(pts) && pts.timescale > 0
                ? (uint64_t)((CMTimeGetSeconds(pts)) * 1000.0)
                : 0;
            delegate.h264Callback(
                (const uint8_t *)annexB.bytes,
                (size_t)annexB.length,
                delegate.vtWidth,
                delegate.vtHeight,
                isKeyframe,
                ptsMs,
                delegate.callbackCtx
            );
        }
    }
}

@implementation KVMFlowStreamDelegate

- (instancetype)init {
    self = [super init];
    if (self) {
        _ciContext = [CIContext contextWithOptions:@{
            kCIContextUseSoftwareRenderer: @NO,
            kCIContextPriorityRequestLow: @NO,
        }];
        _lastEmittedAt = 0;
        _vtSession = NULL;
        _vtWidth = 0;
        _vtHeight = 0;
        _vtFrameIndex = 0;
        _h264BitrateKbps = 4500;
        _targetFps = 30;
        atomic_init(&_forceKeyframeNext, true);
    }
    return self;
}

- (void)teardownEncoder {
    if (_vtSession) {
        VTCompressionSessionCompleteFrames(_vtSession, kCMTimeInvalid);
        VTCompressionSessionInvalidate(_vtSession);
        CFRelease(_vtSession);
        _vtSession = NULL;
    }
    _vtWidth = 0;
    _vtHeight = 0;
}

- (void)dealloc {
    [self teardownEncoder];
}

- (BOOL)ensureEncoderWidth:(uint32_t)width height:(uint32_t)height {
    if (_vtSession && _vtWidth == width && _vtHeight == height) {
        return YES;
    }
    [self teardownEncoder];

    VTCompressionSessionRef session = NULL;
    OSStatus err = VTCompressionSessionCreate(
        NULL,
        (int32_t)width,
        (int32_t)height,
        kCMVideoCodecType_H264,
        NULL,
        NULL,
        NULL,
        kvmflow_vt_output_callback,
        (__bridge void *)self,
        &session
    );
    if (err != noErr || !session) {
        return NO;
    }

    uint32_t fps = _targetFps > 0 ? _targetFps : 30;
    uint32_t bitrateBps = (_h264BitrateKbps > 0 ? _h264BitrateKbps : 4500) * 1000;
    VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
    VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
    VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_Baseline_AutoLevel);
    VTSessionSetProperty(session, kVTCompressionPropertyKey_MaxKeyFrameInterval, (__bridge CFNumberRef)@(fps * 2));
    VTSessionSetProperty(session, kVTCompressionPropertyKey_ExpectedFrameRate, (__bridge CFNumberRef)@(fps));
    VTSessionSetProperty(session, kVTCompressionPropertyKey_AverageBitRate, (__bridge CFNumberRef)@(bitrateBps));
    VTCompressionSessionPrepareToEncodeFrames(session);

    _vtSession = session;
    _vtWidth = width;
    _vtHeight = height;
    atomic_store(&_forceKeyframeNext, true);
    return YES;
}

- (void)stream:(SCStream *)stream
didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
        ofType:(SCStreamOutputType)type
{
    (void)stream;
    if (type != SCStreamOutputTypeScreen || (!self.callback && !self.h264Callback)) {
        return;
    }
    if (self.stoppedFlag && atomic_load(self.stoppedFlag)) {
        return;
    }
    if (!CMSampleBufferIsValid(sampleBuffer)) {
        return;
    }

    CFTimeInterval now = CFAbsoluteTimeGetCurrent();
    BOOL hasDirtyRect = YES;
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    if (attachments && CFArrayGetCount(attachments) > 0) {
        CFDictionaryRef dict = CFArrayGetValueAtIndex(attachments, 0);
        if (dict) {
            CFNumberRef statusNum = CFDictionaryGetValue(dict, SCStreamFrameInfoStatus);
            if (statusNum) {
                NSInteger status = 0;
                CFNumberGetValue(statusNum, kCFNumberNSIntegerType, &status);
                if (status != SCFrameStatusComplete && status != SCFrameStatusStarted) {
                    return;
                }
            }
            CFArrayRef dirtyRects = CFDictionaryGetValue(dict, SCStreamFrameInfoDirtyRects);
            if (dirtyRects) {
                CFIndex dirtyCount = CFArrayGetCount(dirtyRects);
                if (dirtyCount == 0) {
                    hasDirtyRect = NO;
                } else if (dirtyCount == 1) {
                    CGRect rect = CGRectZero;
                    CFDictionaryRef rectDict = CFArrayGetValueAtIndex(dirtyRects, 0);
                    if (rectDict && CGRectMakeWithDictionaryRepresentation(rectDict, &rect)) {
                        if (CGRectIsEmpty(rect)) {
                            hasDirtyRect = NO;
                        }
                    }
                }
            }
        }
    }

    bool forceKeyframe = atomic_exchange(&_forceKeyframeNext, false);

    // Skip unchanged idle desktop frames unless 1.5s elapsed (keepalive frame)
    // or a keyframe was explicitly requested by a remote viewer.
    if (!forceKeyframe && !hasDirtyRect && self.lastEmittedAt > 0 && (now - self.lastEmittedAt) < 1.5) {
        return;
    }

    CVImageBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
    if (!pixelBuffer) {
        if (forceKeyframe) {
            atomic_store(&_forceKeyframeNext, true);
        }
        return;
    }

    uint32_t width = (uint32_t)CVPixelBufferGetWidth(pixelBuffer);
    uint32_t height = (uint32_t)CVPixelBufferGetHeight(pixelBuffer);

    if (self.h264Callback && width >= 16 && height >= 16) {
        if ([self ensureEncoderWidth:width height:height]) {
            uint32_t fps = _targetFps > 0 ? _targetFps : 30;
            CMTime pts = CMTimeMake((int64_t)_vtFrameIndex, (int32_t)fps);
            CMTime duration = CMTimeMake(1, (int32_t)fps);
            _vtFrameIndex += 1;
            NSDictionary *frameProps = forceKeyframe
                ? @{(__bridge NSString *)kVTEncodeFrameOptionKey_ForceKeyFrame: @YES}
                : nil;
            VTCompressionSessionEncodeFrame(
                _vtSession,
                pixelBuffer,
                pts,
                duration,
                (__bridge CFDictionaryRef)frameProps,
                NULL,
                NULL
            );
            self.lastEmittedAt = now;
        }
    }

    if (!self.callback) {
        return;
    }

    NSData *jpegData = nil;

    if (self.ciContext) {
        CIImage *ciImage = [CIImage imageWithCVPixelBuffer:pixelBuffer];
        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if (ciImage && cs) {
            jpegData = [self.ciContext JPEGRepresentationOfImage:ciImage
                                                      colorSpace:cs
                                                         options:@{
                (NSString *)kCGImageDestinationLossyCompressionQuality: @(self.jpegQuality),
            }];
        }
        if (cs) {
            CGColorSpaceRelease(cs);
        }
    }

    if (jpegData && jpegData.length > 0) {
        self.lastEmittedAt = now;
        self.callback(
            (const uint8_t *)jpegData.bytes,
            (size_t)jpegData.length,
            width,
            height,
            self.callbackCtx
        );
        return;
    }

    // Fallback to CoreGraphics ImageIO if CIContext returned nil
    CGImageRef cgImage = NULL;
    OSStatus vtStatus = VTCreateCGImageFromCVPixelBuffer(pixelBuffer, NULL, &cgImage);
    if (vtStatus != noErr || !cgImage) {
        return;
    }

    NSMutableData *fallbackData = [[NSMutableData alloc] initWithCapacity:width * height / 6];
    CGImageDestinationRef dest = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)fallbackData,
        CFSTR("public.jpeg"),
        1,
        NULL
    );
    if (dest) {
        NSDictionary *props = @{
            (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(self.jpegQuality),
            (__bridge NSString *)kCGImageDestinationOptimizeColorForSharing: @YES,
        };
        CGImageDestinationAddImage(dest, cgImage, (__bridge CFDictionaryRef)props);
        if (CGImageDestinationFinalize(dest) && fallbackData.length > 0) {
            self.lastEmittedAt = now;
            self.callback(
                (const uint8_t *)fallbackData.bytes,
                (size_t)fallbackData.length,
                width,
                height,
                self.callbackCtx
            );
        }
        CFRelease(dest);
    }
    CGImageRelease(cgImage);
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    (void)stream;
    (void)error;
}

@end

typedef struct {
    CGVirtualDisplay *virtual_display;
    SCStream *stream;
    KVMFlowStreamDelegate *delegate;
    dispatch_queue_t display_queue;
    dispatch_queue_t capture_queue;
    CGDirectDisplayID display_id;
    atomic_bool stopped;
} KVMFlowVDisplaySession;

static void free_vdisplay_session(KVMFlowVDisplaySession *session) {
    if (!session) return;
    if (session->delegate) {
        [session->delegate teardownEncoder];
    }
    session->stream = nil;
    session->delegate = nil;
    session->virtual_display = nil;
    session->display_queue = nil;
    session->capture_queue = nil;
    free(session);
}

static void write_err(char *err_buf, size_t err_len, const char *msg) {
    if (!err_buf || err_len == 0 || !msg) return;
    snprintf(err_buf, err_len, "%s", msg);
}

static bool display_is_online(CGDirectDisplayID target) {
    uint32_t count = 0;
    CGDirectDisplayID ids[16];
    if (CGGetOnlineDisplayList(16, ids, &count) != kCGErrorSuccess) {
        return false;
    }
    for (uint32_t i = 0; i < count; i++) {
        if (ids[i] == target) return true;
    }
    return false;
}

bool kvmflow_screen_capture_preflight(bool request_prompt) {
    if (CGPreflightScreenCaptureAccess()) {
        return true;
    }
    if (request_prompt) {
        return CGRequestScreenCaptureAccess();
    }
    return false;
}

static bool start_scstream_for_display(
    KVMFlowVDisplaySession *session,
    uint32_t max_width,
    uint32_t fixed_width,
    uint32_t fixed_height,
    bool scale_to_max_width,
    uint32_t target_fps,
    double jpeg_quality,
    uint32_t h264_bitrate_kbps,
    KVMFlowFrameCallback on_frame,
    KVMFlowH264Callback on_h264,
    void *ctx,
    char *err_buf,
    size_t err_len
) {
    __block SCDisplay *targetDisplay = nil;
    __block NSError *contentError = nil;
    dispatch_semaphore_t contentSem = dispatch_semaphore_create(0);
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                              onScreenWindowsOnly:NO
                                                completionHandler:^(SCShareableContent *content, NSError *error) {
        if (error) {
            contentError = error;
        } else if (content) {
            for (SCDisplay *d in content.displays) {
                if (d.displayID == session->display_id) {
                    targetDisplay = d;
                    break;
                }
            }
        }
        dispatch_semaphore_signal(contentSem);
    }];
    if (dispatch_semaphore_wait(contentSem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) != 0) {
        write_err(err_buf, err_len, "等待 macOS ScreenCaptureKit 枚举显示器超时。");
        return false;
    }
    if (contentError || !targetDisplay) {
        const char *detail = contentError ? contentError.localizedDescription.UTF8String : "未找到目标显示器。";
        write_err(err_buf, err_len, detail);
        return false;
    }

    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:targetDisplay excludingWindows:@[]];
    SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
    if (scale_to_max_width) {
        size_t capW = (size_t)targetDisplay.width;
        size_t capH = (size_t)targetDisplay.height;
        size_t limitW = max_width > 0 ? (size_t)max_width : 1920;
        if (capW > limitW && capH > 0) {
            capH = (capH * limitW) / capW;
            capW = limitW;
        }
        config.width = capW & ~1;
        config.height = capH & ~1;
        config.scalesToFit = YES;
    } else {
        config.width = fixed_width & ~1;
        config.height = fixed_height & ~1;
        config.scalesToFit = YES;
    }
    config.minimumFrameInterval = CMTimeMake(1, (int32_t)target_fps);
    config.pixelFormat = kCVPixelFormatType_32BGRA;
    config.showsCursor = YES;
    config.queueDepth = 2;

    KVMFlowStreamDelegate *delegate = [[KVMFlowStreamDelegate alloc] init];
    delegate.callback = on_frame;
    delegate.h264Callback = on_h264;
    delegate.callbackCtx = ctx;
    delegate.jpegQuality = jpeg_quality;
    delegate.h264BitrateKbps = h264_bitrate_kbps;
    delegate.targetFps = target_fps;
    delegate.stoppedFlag = &session->stopped;

    SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:delegate];
    NSError *addErr = nil;
    if (![stream addStreamOutput:delegate type:SCStreamOutputTypeScreen sampleHandlerQueue:session->capture_queue error:&addErr]) {
        write_err(err_buf, err_len, addErr ? addErr.localizedDescription.UTF8String : "添加 ScreenCaptureKit 输出流失败。");
        return false;
    }

    __block NSError *startErr = nil;
    dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
    [stream startCaptureWithCompletionHandler:^(NSError *error) {
        startErr = error;
        dispatch_semaphore_signal(startSem);
    }];
    if (dispatch_semaphore_wait(startSem, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)) != 0 || startErr) {
        write_err(err_buf, err_len, startErr ? startErr.localizedDescription.UTF8String : "启动屏幕捕获流失败。");
        return false;
    }

    session->delegate = delegate;
    session->stream = stream;
    return true;
}

void *kvmflow_vdisplay_start(
    uint32_t width,
    uint32_t height,
    bool hi_dpi,
    uint32_t target_fps,
    double jpeg_quality,
    bool mirror_main,
    KVMFlowFrameCallback on_frame,
    void *ctx,
    char *err_buf,
    size_t err_len
) {
    @autoreleasepool {
        if (!CGPreflightScreenCaptureAccess()) {
            write_err(
                err_buf,
                err_len,
                "需要 macOS「屏幕录制」权限才能共享无线副屏。请先点击「去授权」，或在 系统设置 > 隐私与安全性 > 屏幕录制 中勾选 KVMFlow 后重启应用。"
            );
            return NULL;
        }

        if (width < 320) width = 1920;
        if (height < 240) height = 1200;
        if (target_fps < 10) target_fps = 10;
        if (target_fps > 60) target_fps = 60;
        if (jpeg_quality < 0.25) jpeg_quality = 0.25;
        if (jpeg_quality > 0.95) jpeg_quality = 0.95;

        KVMFlowVDisplaySession *session = calloc(1, sizeof(KVMFlowVDisplaySession));
        if (!session) {
            write_err(err_buf, err_len, "分配副屏会话内存失败。");
            return NULL;
        }
        atomic_init(&session->stopped, false);
        session->display_queue = dispatch_queue_create("io.github.iqnren.kvmflow.vdisplay.driver", DISPATCH_QUEUE_SERIAL);
        session->capture_queue = dispatch_queue_create("io.github.iqnren.kvmflow.vdisplay.capture", DISPATCH_QUEUE_SERIAL);

        if (mirror_main) {
            session->display_id = CGMainDisplayID();
        } else {
            uint32_t scale = hi_dpi ? 2 : 1;
            CGVirtualDisplayDescriptor *desc = [[CGVirtualDisplayDescriptor alloc] init];
            desc.queue = session->display_queue;
            desc.name = @"KVMFlow Wireless Display";
            desc.maxPixelsWide = width * scale;
            desc.maxPixelsHigh = height * scale;
            double aspect = (double)height / (double)width;
            desc.sizeInMillimeters = CGSizeMake(280.0, 280.0 * aspect);
            desc.vendorID = 0x4B56;
            desc.productID = 0x4601;
            desc.serialNum = 0x202601;
            desc.redPrimary = CGPointMake(0.6400, 0.3300);
            desc.greenPrimary = CGPointMake(0.3000, 0.6000);
            desc.bluePrimary = CGPointMake(0.1500, 0.0600);
            desc.whitePoint = CGPointMake(0.3127, 0.3290);

            CGVirtualDisplay *vd = [[CGVirtualDisplay alloc] initWithDescriptor:desc];
            if (!vd) {
                free_vdisplay_session(session);
                write_err(err_buf, err_len, "创建 macOS 虚拟显示器失败（当前系统环境不支持 CGVirtualDisplay）。");
                return NULL;
            }

            CGVirtualDisplayMode *mode = [[CGVirtualDisplayMode alloc]
                initWithWidth:width
                       height:height
                  refreshRate:60.0];
            CGVirtualDisplaySettings *settings = [[CGVirtualDisplaySettings alloc] init];
            settings.hiDPI = hi_dpi ? 1 : 0;
            settings.modes = @[mode];
            [vd applySettings:settings];

            session->virtual_display = vd;
            session->display_id = vd.displayID;

            for (int attempt = 0; attempt < 25; attempt++) {
                if (display_is_online(session->display_id)) break;
                [NSThread sleepForTimeInterval:0.04];
            }
        }

        if (!start_scstream_for_display(
                session,
                width,
                width,
                height,
                mirror_main,
                target_fps,
                jpeg_quality,
                4500,
                on_frame,
                NULL,
                ctx,
                err_buf,
                err_len)) {
            free_vdisplay_session(session);
            return NULL;
        }
        return session;
    }
}

void *kvmflow_display_capture_start(
    uint32_t display_id,
    uint32_t max_width,
    uint32_t target_fps,
    double jpeg_quality,
    uint32_t h264_bitrate_kbps,
    KVMFlowFrameCallback on_jpeg,
    KVMFlowH264Callback on_h264,
    void *ctx,
    char *err_buf,
    size_t err_len
) {
    @autoreleasepool {
        if (!CGPreflightScreenCaptureAccess()) {
            write_err(
                err_buf,
                err_len,
                "需要 macOS「屏幕录制」权限才能被远程观看。请到 系统设置 > 隐私与安全性 > 屏幕录制 勾选 KVMFlow 后重启应用。"
            );
            return NULL;
        }

        if (max_width < 640) max_width = 1920;
        if (target_fps < 10) target_fps = 10;
        if (target_fps > 60) target_fps = 60;
        if (jpeg_quality < 0.25) jpeg_quality = 0.25;
        if (jpeg_quality > 0.95) jpeg_quality = 0.95;
        if (h264_bitrate_kbps < 500) h264_bitrate_kbps = 4500;

        KVMFlowVDisplaySession *session = calloc(1, sizeof(KVMFlowVDisplaySession));
        if (!session) {
            write_err(err_buf, err_len, "分配远程桌面捕获内存失败。");
            return NULL;
        }
        atomic_init(&session->stopped, false);
        session->display_queue = dispatch_queue_create("io.github.iqnren.kvmflow.rdesk.driver", DISPATCH_QUEUE_SERIAL);
        session->capture_queue = dispatch_queue_create("io.github.iqnren.kvmflow.rdesk.capture", DISPATCH_QUEUE_SERIAL);
        session->display_id = display_id != 0 ? display_id : CGMainDisplayID();

        if (!start_scstream_for_display(
                session,
                max_width,
                max_width,
                0,
                true,
                target_fps,
                jpeg_quality,
                h264_bitrate_kbps,
                on_jpeg,
                on_h264,
                ctx,
                err_buf,
                err_len)) {
            free_vdisplay_session(session);
            return NULL;
        }
        return session;
    }
}

void kvmflow_display_capture_request_keyframe(void *handle) {
    if (!handle) return;
    KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
    if (session->delegate) {
        atomic_store(&session->delegate->_forceKeyframeNext, true);
    }
}

void kvmflow_display_inject_key(void *handle, uint16_t mac_keycode, bool down) {
    if (!handle) return;
    KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
    if (atomic_load(&session->stopped)) return;
    CGEventRef ev = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)mac_keycode, down);
    if (ev) {
        CGEventPost(kCGHIDEventTap, ev);
        CFRelease(ev);
    }
}

void kvmflow_vdisplay_stop(void *handle) {
    if (!handle) return;
    @autoreleasepool {
        KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
        atomic_store(&session->stopped, true);
        if (session->stream) {
            dispatch_semaphore_t stopSem = dispatch_semaphore_create(0);
            [session->stream stopCaptureWithCompletionHandler:^(NSError *error) {
                (void)error;
                dispatch_semaphore_signal(stopSem);
            }];
            dispatch_semaphore_wait(stopSem, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
            session->stream = nil;
        }
        free_vdisplay_session(session);
    }
}

uint32_t kvmflow_vdisplay_display_id(void *handle) {
    if (!handle) return 0;
    KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
    return session->display_id;
}

bool kvmflow_vdisplay_bounds(void *handle, double *x, double *y, double *w, double *h) {
    if (!handle) return false;
    KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
    CGRect bounds = CGDisplayBounds(session->display_id);
    if (x) *x = bounds.origin.x;
    if (y) *y = bounds.origin.y;
    if (w) *w = bounds.size.width;
    if (h) *h = bounds.size.height;
    return bounds.size.width > 0 && bounds.size.height > 0;
}

void kvmflow_vdisplay_inject_pointer(
    void *handle,
    uint32_t kind,
    double norm_x,
    double norm_y,
    int32_t button,
    int32_t delta_x,
    int32_t delta_y
) {
    if (!handle) return;
    KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
    if (atomic_load(&session->stopped)) return;
    CGRect bounds = CGDisplayBounds(session->display_id);
    if (bounds.size.width <= 0 || bounds.size.height <= 0) return;

    if (norm_x < 0.0) norm_x = 0.0;
    if (norm_x > 1.0) norm_x = 1.0;
    if (norm_y < 0.0) norm_y = 0.0;
    if (norm_y > 1.0) norm_y = 1.0;

    CGPoint pt = CGPointMake(
        bounds.origin.x + norm_x * bounds.size.width,
        bounds.origin.y + norm_y * bounds.size.height
    );

    if (kind == 4) {
        // Scroll wheel (pixels)
        CGEventRef ev = CGEventCreateScrollWheelEvent(
            NULL,
            kCGScrollEventUnitPixel,
            2,
            delta_y,
            delta_x
        );
        if (ev) {
            CGEventSetLocation(ev, pt);
            CGEventPost(kCGHIDEventTap, ev);
            CFRelease(ev);
        }
        return;
    }

    CGEventType evType = kCGEventMouseMoved;
    CGMouseButton cgBtn = kCGMouseButtonLeft;
    if (button == 2) cgBtn = kCGMouseButtonRight;
    else if (button == 1) cgBtn = kCGMouseButtonCenter;

    if (kind == 0) {
        evType = kCGEventMouseMoved;
    } else if (kind == 1) {
        evType = (cgBtn == kCGMouseButtonRight) ? kCGEventRightMouseDown :
                 (cgBtn == kCGMouseButtonCenter) ? kCGEventOtherMouseDown : kCGEventLeftMouseDown;
    } else if (kind == 2) {
        evType = (cgBtn == kCGMouseButtonRight) ? kCGEventRightMouseUp :
                 (cgBtn == kCGMouseButtonCenter) ? kCGEventOtherMouseUp : kCGEventLeftMouseUp;
    } else if (kind == 3) {
        evType = (cgBtn == kCGMouseButtonRight) ? kCGEventRightMouseDragged :
                 (cgBtn == kCGMouseButtonCenter) ? kCGEventOtherMouseDragged : kCGEventLeftMouseDragged;
    }

    CGEventRef ev = CGEventCreateMouseEvent(NULL, evType, pt, cgBtn);
    if (ev) {
        CGEventPost(kCGHIDEventTap, ev);
        CFRelease(ev);
    }
}

void kvmflow_vdisplay_inject_text(void *handle, const char *utf8_text) {
    if (!handle || !utf8_text) return;
    KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
    if (atomic_load(&session->stopped)) return;
    @autoreleasepool {
        NSString *str = [NSString stringWithUTF8String:utf8_text];
        if (!str || str.length == 0) return;
        NSUInteger len = str.length;
        UniChar *chars = (UniChar *)malloc(len * sizeof(UniChar));
        if (!chars) return;
        [str getCharacters:chars range:NSMakeRange(0, len)];
        CGEventRef down = CGEventCreateKeyboardEvent(NULL, 0, true);
        CGEventRef up = CGEventCreateKeyboardEvent(NULL, 0, false);
        if (down && up) {
            CGEventKeyboardSetUnicodeString(down, (UniCharCount)len, chars);
            CGEventKeyboardSetUnicodeString(up, (UniCharCount)len, chars);
            CGEventPost(kCGHIDEventTap, down);
            CGEventPost(kCGHIDEventTap, up);
        }
        if (down) CFRelease(down);
        if (up) CFRelease(up);
        free(chars);
    }
}

void kvmflow_vdisplay_inject_special_key(void *handle, uint16_t mac_keycode) {
    if (!handle) return;
    KVMFlowVDisplaySession *session = (KVMFlowVDisplaySession *)handle;
    if (atomic_load(&session->stopped)) return;
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)mac_keycode, true);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)mac_keycode, false);
    if (down) {
        CGEventPost(kCGHIDEventTap, down);
        CFRelease(down);
    }
    if (up) {
        CGEventPost(kCGHIDEventTap, up);
        CFRelease(up);
    }
}
