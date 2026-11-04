#import <AppKit/AppKit.h>
#include <stdio.h>
#include <string.h>

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app finishLaunching];
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        panel.title = @"SharingAI · 打开数据集";
        panel.message = @"请选择包含 meta/info.json 的 LeRobot 数据集文件夹";
        BOOL exporting = argc > 3 && strcmp(argv[3], "export") == 0;
        if (exporting) {
            panel.title = @"SharingAI · 选择导出位置";
            panel.message = @"请选择保存位置，工作台将在其中创建新数据集文件夹；名称可在导出窗口中修改";
        }
        panel.prompt = @"选择文件夹";
        panel.canChooseDirectories = YES;
        panel.canChooseFiles = NO;
        panel.canCreateDirectories = exporting;
        panel.allowsMultipleSelection = NO;
        if (argc > 1) panel.directoryURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]] isDirectory:YES];
        [app activateIgnoringOtherApps:YES];
        NSString *selected = nil;
        if ([panel runModal] == NSModalResponseOK && panel.URL) selected = panel.URL.path;
        if (argc > 2) {
            NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"path": selected ?: [NSNull null]} options:0 error:nil];
            [data writeToFile:[NSString stringWithUTF8String:argv[2]] atomically:YES];
        }
    }
    return 0;
}
