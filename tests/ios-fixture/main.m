#import <UIKit/UIKit.h>

@interface FixtureController : UIViewController
@end
@implementation FixtureController
- (void)viewDidLoad {
  [super viewDidLoad];
  self.title = @"Ioser Fixture";
  self.view.backgroundColor = UIColor.systemBackgroundColor;
  UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
  [button setTitle:@"Explore details" forState:UIControlStateNormal];
  button.accessibilityIdentifier = @"explore-details";
  button.frame = CGRectMake(30, 180, 300, 60);
  [button addTarget:self action:@selector(openDetails) forControlEvents:UIControlEventTouchUpInside];
  [self.view addSubview:button];
}
- (void)openDetails {
  UIViewController *details = [UIViewController new];
  details.title = @"Details";
  details.view.backgroundColor = UIColor.systemBackgroundColor;
  UILabel *label = [[UILabel alloc] initWithFrame:CGRectMake(30, 180, 300, 60)];
  label.text = @"Exploration reached details";
  [details.view addSubview:label];
  [self.navigationController pushViewController:details animated:YES];
}
@end

@interface FixtureDelegate : UIResponder <UIApplicationDelegate>
@property(strong, nonatomic) UIWindow *window;
@end
@implementation FixtureDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
  self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
  self.window.rootViewController = [[UINavigationController alloc] initWithRootViewController:[FixtureController new]];
  [self.window makeKeyAndVisible];
  return YES;
}
@end
int main(int argc, char **argv) {
  @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass(FixtureDelegate.class)); }
}
