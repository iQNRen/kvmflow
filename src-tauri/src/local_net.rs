//! KVMFlow only listens to its own network.
//!
//! Another computer may reach this one because it sits on a network this
//! computer has an interface on, or because KVMFlow called that address first
//! (a peer added by hand across a router, or behind a forwarded port).
//! Anything else is dropped without an answer, so a computer off the LAN
//! cannot even learn that the ports are open.

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError},
    time::{Duration, Instant},
};

/// Interface addresses are read from the OS at most this often. Joining or
/// leaving a network is picked up within that time.
const INTERFACE_REFRESH: Duration = Duration::from_secs(5);
/// An address KVMFlow called is trusted this long after the last call.
const DIALED_TTL: Duration = Duration::from_secs(600);
/// Beyond this, the address called longest ago gives way.
const DIALED_MAX: usize = 256;
/// A mask wider than a class A network is a tunnel route, never a LAN.
const MIN_V4_PREFIX: u32 = 8;
const WARN_INTERVAL: Duration = Duration::from_secs(10);

struct Interfaces {
    read_at: Instant,
    /// `(address, netmask)` of every interface that has both.
    subnets: Vec<(IpAddr, IpAddr)>,
}

static INTERFACES: Mutex<Option<Arc<Interfaces>>> = Mutex::new(None);
static DIALED: OnceLock<Mutex<HashMap<IpAddr, Instant>>> = OnceLock::new();

/// The addresses KVMFlow called, and when.
fn called() -> MutexGuard<'static, HashMap<IpAddr, Instant>> {
    DIALED
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Not more than one line per interval: a port scanner must not fill the log.
struct Rate {
    last: Mutex<Option<Instant>>,
}

impl Rate {
    fn fire(&self, line: impl FnOnce()) {
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        if last.is_some_and(|at| at.elapsed() < WARN_INTERVAL) {
            return;
        }
        *last = Some(Instant::now());
        line();
    }
}

static UNREADABLE: Rate = Rate { last: Mutex::new(None) };
static DROPPED: Rate = Rate { last: Mutex::new(None) };

/// Whether a packet or connection from `source` should be read at all.
pub(crate) fn accepts(source: SocketAddr) -> bool {
    let ip = source.ip();
    if is_local(ip) || was_dialed(ip) {
        return true;
    }
    DROPPED.fire(|| {
        log::warn!(
            "dropped a packet from {source}: it is not on a network this computer is on, and KVMFlow never called it"
        )
    });
    false
}

/// KVMFlow is sending to `ip`: whatever it answers is welcome, wherever it is.
pub(crate) fn note_dialed(ip: IpAddr) {
    // An address on this computer's own network, a broadcast or a multicast
    // needs no remembering.
    if is_local(ip) || ip.is_multicast() || matches!(ip, IpAddr::V4(v4) if v4.is_broadcast()) {
        return;
    }
    remember(&mut called(), ip, Instant::now());
}

/// Records `ip`, forgetting what has expired and, past `DIALED_MAX`, whatever
/// was called longest ago.
fn remember(called: &mut HashMap<IpAddr, Instant>, ip: IpAddr, now: Instant) {
    called.retain(|_, at| now.duration_since(*at) < DIALED_TTL);
    while called.len() >= DIALED_MAX {
        let oldest = called
            .iter()
            .min_by_key(|(_, at)| *at)
            .map(|(ip, _)| *ip)
            .expect("the map is not empty");
        called.remove(&oldest);
    }
    called.insert(ip, now);
}

fn was_dialed(ip: IpAddr) -> bool {
    called().get(&ip).is_some_and(|at| at.elapsed() < DIALED_TTL)
}

/// Whether `ip` is on a network this computer has an interface on. Loopback
/// counts: nothing is more local than this machine.
pub(crate) fn is_local(ip: IpAddr) -> bool {
    // Until the OS says which networks this computer is on, the filter steps
    // aside: cutting a computer off from its own LAN would be the worse failure.
    let Some(interfaces) = interfaces() else {
        return true;
    };
    local_to(ip, &interfaces.subnets)
}

/// `ip` is loopback, or inside one of `subnets`.
fn local_to(ip: IpAddr, subnets: &[(IpAddr, IpAddr)]) -> bool {
    // An IPv4 address wrapped in IPv6 is the IPv4 address.
    if let IpAddr::V6(v6) = ip {
        if let Some(mapped) = v6.to_ipv4_mapped() {
            return local_to(IpAddr::V4(mapped), subnets);
        }
    }
    ip.is_loopback() || subnets.iter().any(|(address, mask)| same_subnet(*address, ip, *mask))
}

fn same_subnet(address: IpAddr, ip: IpAddr, mask: IpAddr) -> bool {
    match (address, ip, mask) {
        (IpAddr::V4(address), IpAddr::V4(ip), IpAddr::V4(mask)) => {
            u32::from(address) & u32::from(mask) == u32::from(ip) & u32::from(mask)
        }
        (IpAddr::V6(address), IpAddr::V6(ip), IpAddr::V6(mask)) => address
            .segments()
            .iter()
            .zip(ip.segments())
            .zip(mask.segments())
            .all(|((address, ip), mask)| address & mask == ip & mask),
        _ => false,
    }
}

/// The interface addresses, read again at most every few seconds. `None` when
/// the OS would not say.
fn interfaces() -> Option<Arc<Interfaces>> {
    let mut cached = INTERFACES.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(current) = cached
        .as_ref()
        .filter(|current| current.read_at.elapsed() < INTERFACE_REFRESH)
    {
        return Some(Arc::clone(current));
    }
    let list = if_addrs::get_if_addrs()
        .map_err(|error| {
            UNREADABLE.fire(|| {
                log::warn!(
                    "cannot read this computer's network interfaces; every address counts as local for now: {error}"
                )
            })
        })
        .ok()?;
    *cached = Some(Arc::new(Interfaces {
        read_at: Instant::now(),
        subnets: subnets_of(&list),
    }));
    cached.as_ref().map(Arc::clone)
}

fn subnets_of(interfaces: &[if_addrs::Interface]) -> Vec<(IpAddr, IpAddr)> {
    interfaces
        .iter()
        .filter_map(|interface| match &interface.addr {
            // An interface still waiting for its address reports 0.0.0.0 with
            // no mask, which would match the whole internet.
            if_addrs::IfAddr::V4(address) => {
                (u32::from(address.netmask).count_ones() >= MIN_V4_PREFIX)
                    .then(|| (interface.ip(), IpAddr::V4(address.netmask)))
            }
            if_addrs::IfAddr::V6(address) => (address.netmask != Ipv6Addr::UNSPECIFIED)
                .then(|| (interface.ip(), IpAddr::V6(address.netmask))),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;

    fn at(address: &str) -> IpAddr {
        address.parse().unwrap()
    }

    fn interface(addr: if_addrs::IfAddr) -> if_addrs::Interface {
        if_addrs::Interface {
            name: "test0".into(),
            addr,
            index: Some(1),
            #[cfg(windows)]
            adapter_name: String::new(),
        }
    }

    fn lan(ip: &str, netmask: &str) -> if_addrs::Interface {
        interface(if_addrs::IfAddr::V4(if_addrs::Ifv4Addr {
            ip: ip.parse().unwrap(),
            netmask: netmask.parse().unwrap(),
            prefixlen: u32::from(netmask.parse::<Ipv4Addr>().unwrap()).count_ones() as u8,
            broadcast: None,
        }))
    }

    fn lan_v6(ip: &str, netmask: &str) -> if_addrs::Interface {
        interface(if_addrs::IfAddr::V6(if_addrs::Ifv6Addr {
            ip: ip.parse().unwrap(),
            netmask: netmask.parse().unwrap(),
            prefixlen: 128,
            broadcast: None,
        }))
    }

    #[test]
    fn a_computer_in_an_interface_subnet_is_local_and_one_beside_it_is_not() {
        let subnets = subnets_of(&[lan("192.168.8.138", "255.255.255.0")]);
        assert!(local_to(at("192.168.8.19"), &subnets));
        assert!(local_to(at("192.168.8.138"), &subnets));
        assert!(local_to(at("192.168.8.255"), &subnets));
        assert!(!local_to(at("192.168.9.19"), &subnets));
        assert!(!local_to(at("8.8.8.8"), &subnets));
        assert!(!local_to(at("203.0.113.7"), &subnets));
    }

    #[test]
    fn the_mask_decides_how_much_of_the_network_is_local() {
        let subnets = subnets_of(&[
            lan("10.1.2.3", "255.255.0.0"),
            lan("172.16.4.5", "255.255.255.252"),
        ]);
        assert!(local_to(at("10.1.200.7"), &subnets));
        assert!(!local_to(at("10.2.1.1"), &subnets));
        // A point-to-point tunnel is local to exactly its four addresses.
        assert!(local_to(at("172.16.4.6"), &subnets));
        assert!(!local_to(at("172.16.4.8"), &subnets));
    }

    #[test]
    fn loopback_is_local_in_every_spelling() {
        assert!(local_to(at("127.0.0.1"), &[]));
        assert!(local_to(at("::1"), &[]));
        assert!(local_to(at("::ffff:127.0.0.1"), &[]));
        let home = subnets_of(&[lan("192.168.8.138", "255.255.255.0")]);
        // An IPv4 address wrapped in IPv6 is the IPv4 address.
        assert!(!local_to(at("::ffff:192.168.8.19"), &[]));
        assert!(local_to(at("::ffff:192.168.8.19"), &home));
    }

    #[test]
    fn an_interface_without_an_address_or_wider_than_a_class_a_is_ignored() {
        let subnets = subnets_of(&[
            lan("0.0.0.0", "0.0.0.0"),
            lan("198.18.0.1", "255.255.255.252"),
            lan("10.0.0.1", "255.0.0.0"),
            lan("11.0.0.1", "254.0.0.0"),
            lan("192.0.2.1", "0.0.0.0"),
        ]);
        // The empty masks and the /7 would have matched the whole internet.
        assert!(!local_to(at("8.8.8.8"), &subnets));
        assert!(!local_to(at("11.200.0.1"), &subnets));
        assert!(local_to(at("198.18.0.2"), &subnets));
        assert!(local_to(at("10.200.0.1"), &subnets));
        assert_eq!(subnets.len(), 2);
    }

    #[test]
    fn ipv6_follows_its_own_mask() {
        let subnets = subnets_of(&[
            lan_v6("fe80::1", "ffff:ffff:ffff:ffff::"),
            lan_v6("2001:db8::1", "::"),
        ]);
        assert!(local_to(at("fe80::2"), &subnets));
        assert!(!local_to(at("fe80:0:0:1::2"), &subnets));
        // Only the same family can share a subnet.
        assert!(!local_to(at("192.168.8.19"), &subnets));
        assert_eq!(subnets.len(), 1);
    }

    #[test]
    fn this_computer_and_its_neighbours_on_the_lan_are_local() {
        assert!(is_local(at("127.0.0.1")));
        let Ok(interfaces) = if_addrs::get_if_addrs() else {
            return;
        };
        for interface in &interfaces {
            let if_addrs::IfAddr::V4(address) = &interface.addr else {
                continue;
            };
            let own = IpAddr::V4(address.ip);
            assert!(is_local(own), "{own}");
            let [a, b, c, last] = address.ip.octets();
            let [_, _, _, mask_last] = address.netmask.octets();
            // Where the last bit belongs to the host part, the address next
            // door is a computer on this computer's LAN: it must be let in.
            if mask_last & 1 == 0 {
                let neighbour = IpAddr::V4(Ipv4Addr::new(a, b, c, last ^ 1));
                assert!(is_local(neighbour), "{neighbour} next to {own}");
            }
        }
    }

    /// The called addresses and the interface cache are shared by the whole
    /// process, so one test at a time touches them.
    static SERIAL: Mutex<()> = Mutex::new(());

    /// Whether the filter can be observed on this machine at all. When the
    /// interfaces cannot be read it lets everything through, by design.
    fn filter_active() -> bool {
        !is_local(at("203.0.113.8"))
    }

    #[test]
    fn an_address_outside_every_network_is_only_heard_from_after_it_was_called() {
        let _serial = SERIAL.lock().unwrap_or_else(PoisonError::into_inner);
        called().clear();
        if !filter_active() {
            return;
        }
        let from = |ip: &str| SocketAddr::new(at(ip), 47833);
        assert!(!accepts(from("203.0.113.7")));
        note_dialed(at("203.0.113.7"));
        assert!(accepts(from("203.0.113.7")));
        assert!(accepts(SocketAddr::new(at("203.0.113.7"), 40000)));
        assert!(!accepts(from("203.0.113.8")));
        assert!(!accepts(from("2001:db8::7")));
        // What is on this computer's own network needs no call.
        assert!(accepts(from("127.0.0.1")));
    }

    #[test]
    fn the_loopback_a_broadcast_and_a_multicast_are_never_noted_as_called() {
        let _serial = SERIAL.lock().unwrap_or_else(PoisonError::into_inner);
        if !filter_active() {
            return;
        }
        called().clear();
        note_dialed(at("255.255.255.255"));
        note_dialed(at("224.0.0.1"));
        note_dialed(at("ff02::1"));
        assert!(called().is_empty());
        note_dialed(at("198.51.100.9"));
        assert_eq!(called().len(), 1);
        assert!(called().contains_key(&at("198.51.100.9")));
    }

    #[test]
    fn what_was_called_stops_counting_after_the_ttl() {
        let mut map = HashMap::new();
        let now = Instant::now();
        remember(&mut map, at("198.51.100.9"), now - DIALED_TTL - Duration::from_secs(1));
        remember(&mut map, at("198.51.100.10"), now);
        assert_eq!(map.len(), 1, "the expired address was forgotten");
    }

    #[test]
    fn the_called_addresses_stay_bounded_by_dropping_the_oldest() {
        let nth = |index: usize| IpAddr::V4(Ipv4Addr::from(0xc000_0200 + index as u32));
        let mut map = HashMap::new();
        let now = Instant::now();
        // Called one after another, so which one is oldest is not in doubt.
        for index in 0..(DIALED_MAX + 3) {
            remember(&mut map, nth(index), now + Duration::from_secs(index as u64));
        }
        assert_eq!(map.len(), DIALED_MAX);
        // The first three gave way; everything after them is still in.
        assert!(!map.contains_key(&nth(2)));
        assert!(map.contains_key(&nth(3)));
        assert!(map.contains_key(&nth(DIALED_MAX + 2)));
    }
}
